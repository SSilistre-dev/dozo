# Measurement image for the Linux desktop app: Xvfb plus the tools measure.py polls with.
# The AppImage brings its own WebKitGTK; the packages below are what it expects from the system.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates xvfb xauth xdotool x11-utils imagemagick python3 minisign \
      libgtk-3-0t64 libgl1 libgl1-mesa-dri libegl1 libglx-mesa0 libssl3t64 libfuse2t64 \
      libayatana-appindicator3-1 fonts-dejavu-core fonts-noto-color-emoji \
      dbus dbus-x11 libgstreamer1.0-0 gstreamer1.0-plugins-base \
    && rm -rf /var/lib/apt/lists/*
