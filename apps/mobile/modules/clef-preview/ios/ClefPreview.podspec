Pod::Spec.new do |s|
  s.name = 'ClefPreview'
  s.version = '1.0.0'
  s.summary = 'Local document preview for Clef chat'
  s.description = s.summary
  s.license = 'MIT'
  s.author = 'Clef'
  s.homepage = 'https://localhost/'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'QuickLook'
end
