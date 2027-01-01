import { expect, it } from 'vitest'
import { snapOpen, type SlideMode } from '../src/gestures'

const snap=(mode:SlideMode,dx:number,vx=0,cancelled=false)=>snapOpen({mode,dx,vx,distance:400,cancelled})

it('pops past 32 percent or on a fast edge swipe, and springs back on cancellation',()=>{
  expect(snap('edge',128,.45)).toBe(true)
  expect(snap('edge',129)).toBe(false)
  expect(snap('edge',24,.5)).toBe(false)
  expect(snap('edge',240,.6,true)).toBe(true)
})

it('mirrors drawer gestures at 30 percent and row actions at half travel',()=>{
  expect(snap('pull',118)).toBe(false)
  expect(snap('pull',121)).toBe(true)
  expect(snap('dismiss',118)).toBe(true)
  expect(snap('dismiss',121)).toBe(false)
  expect(snap('dismiss',20,.5)).toBe(false)
  expect(snap('reveal',205)).toBe(true)
  expect(snap('hide',90)).toBe(true)
  expect(snap('hide',24,.6)).toBe(false)
})
