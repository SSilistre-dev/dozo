Pod::Spec.new do |s|
  s.name           = 'DozoHomeScreen'
  s.version        = '0.1.0'
  s.summary        = 'Home screen widget snapshot, quick actions and Siri shortcut refresh'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WidgetKit'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
