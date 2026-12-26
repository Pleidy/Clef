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
      info.NSMicrophoneUsageDescription = '聊天听写在 iPhone 上将语音转为文字。使用远程听写时，语音会加密发送到已授权的电脑。'
      info.NSSpeechRecognitionUsageDescription = '在 iPhone 上将你的语音转为可编辑的聊天草稿。'
      return mod
    },
  )
