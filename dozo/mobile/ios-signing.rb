#!/usr/bin/env ruby
# Manual signing for the generated Xcode project (build.sh archive with DOZO_IOS_KEYCHAIN). The
# project is build output, made anew by every prebuild; nothing in the repository is changed.
#   ios-signing.rb <project.xcodeproj> list
#       one "<target>\t<bundle id>" line for each target that is signed with a provisioning
#       profile: the app and every extension or app inside it
#   ios-signing.rb <project.xcodeproj> set <team id> <certificate sha1> <names file>
#       gives each of those targets manual signing with that certificate (its SHA-1, which names one
#       certificate where a team's share their name) and the profile the names file has for its
#       bundle id (lines of "<bundle id>\t<profile name>")
# Exit 0, or 2 with one line saying why. The xcodeproj gem is the one CocoaPods brings.
require "xcodeproj"

def fail_with(text)
  warn "[ios-signing] FAILED: #{text}"
  exit 2
end

path, command, *rest = ARGV
usage = "usage: ios-signing.rb <project.xcodeproj> list | set <team id> <certificate sha1> <names file>"
fail_with(usage) unless path && %w[list set].include?(command) && rest.length == (command == "set" ? 3 : 0)

project = Xcodeproj::Project.open(path)
# An app, an app extension, a watch app: the bundles a profile goes into. Not a library or a framework.
profiled = project.native_targets.select { |target| target.product_type.to_s =~ /application|extension/ }
fail_with("#{path} has no app target") if profiled.empty?

# The id the archive is made with (the Release configuration), written out in the project.
bundle_id = lambda do |target|
  release = target.build_configurations.find { |config| config.name == "Release" } || target.build_configurations.first
  id = release.build_settings["PRODUCT_BUNDLE_IDENTIFIER"].to_s
  fail_with("#{target.name}: the bundle id is not written out (#{id.inspect})") unless id =~ /\A[A-Za-z0-9.-]+\z/
  id
end

if command == "list"
  profiled.each { |target| puts "#{target.name}\t#{bundle_id.call(target)}" }
  exit 0
end

team, identity, names_file = rest
fail_with("the certificate's SHA-1 is not 40 hex digits") unless identity =~ /\A[0-9A-F]{40}\z/
names = File.readlines(names_file, chomp: true).to_h { |line| line.split("\t", 2) }
attributes = (project.root_object.attributes["TargetAttributes"] ||= {})
profiled.each do |target|
  id = bundle_id.call(target)
  name = names[id] or fail_with("#{target.name}: no profile for #{id}")
  target.build_configurations.each do |config|
    config.build_settings.merge!(
      "CODE_SIGN_STYLE" => "Manual",
      "DEVELOPMENT_TEAM" => team,
      "CODE_SIGN_IDENTITY" => identity,
      "PROVISIONING_PROFILE_SPECIFIER" => name
    )
    # A setting for one SDK would win over the plain one.
    config.build_settings.delete_if { |key, _| key.start_with?("CODE_SIGN_IDENTITY[", "PROVISIONING_PROFILE") && key != "PROVISIONING_PROFILE_SPECIFIER" }
  end
  (attributes[target.uuid] ||= {})["ProvisioningStyle"] = "Manual"
  puts "[ios-signing] #{target.name}: #{id}, #{name}"
end
project.save
