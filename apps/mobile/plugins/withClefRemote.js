const { withPodfile, withInfoPlist } = require('expo/config-plugins')

module.exports = (config) =>
  withInfoPlist(
    withPodfile(config, (mod) => {
      const podfile = mod.modResults
      if (!/^\s*pod ['"]ClefRemoteKit['"]/m.test(podfile.contents)) {
        const target = /^target ['"]Clef['"] do/m
        if (!target.test(podfile.contents)) throw Error('Clef iOS target missing')
        podfile.contents = podfile.contents.replace(
          target,
          "$&\n  pod 'ClefRemoteKit', :path => '../../../packages/remote-kit'",
        )
      }
      return mod
    }),
    (mod) => {
      const info = mod.modResults
      info.CADisableMinimumFrameDurationOnPhone = true
      info.NSBonjourServices = [...new Set([...(info.NSBonjourServices || []), '_clef-remote._tcp'])]
      info.NSPhotoLibraryAddUsageDescription = '将你选择的远控图片保存到相册。'
      info.NSMicrophoneUsageDescription = '在你使用远程听写时采集语音并加密发送到已授权的电脑。'
      return mod
    },
  )
