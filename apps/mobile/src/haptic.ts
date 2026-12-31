export function haptic(style:'selection'|'light'|'success'|'warning'){
  try{require('expo').requireNativeModule('ClefPreview').haptic(style)}
  catch{ /* Older native builds have no haptic bridge. */ }
}
