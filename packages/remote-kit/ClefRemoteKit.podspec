Pod::Spec.new do |s|
  s.name = 'ClefRemoteKit'
  s.version = '1.0.0'
  s.summary = 'Clef authenticated remote input protocol'
  s.author = 'Clef'
  s.homepage = 'https://clef.app'
  s.license = 'Proprietary'
  s.source = { :git => s.homepage + '/clef.git', :tag => s.version.to_s }
  s.platforms = { :ios => '16.4' }
  s.static_framework = true
  s.swift_version = '5.9'
  s.source_files = 'Sources/ClefRemoteKit/*.swift'
end
