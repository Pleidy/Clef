export type SlideMode='edge'|'pull'|'dismiss'|'reveal'|'hide'
export type SlideEnd={mode:SlideMode,dx:number,vx:number,distance:number,cancelled:boolean}

// Native sends both displacement and velocity in the gesture's intended direction.
export function snapOpen({mode,dx,vx,distance,cancelled}:SlideEnd){
  const threshold=mode==='edge' ? .32 : mode==='pull'||mode==='dismiss' ? .30 : .5
  const completed=!cancelled && (dx>distance*threshold || vx>.45)
  return mode==='pull'||mode==='reveal'?completed:!completed
}
