import { lazy } from 'react'
import { Monitor } from '@clef/desktop-ui'
import type { RendererExtension } from '../renderer'
import { manifest } from './manifest'

const Remote=lazy(()=>import('../../renderer/remote-settings'))
export default {
  manifest, Icon:Monitor,
  Page:({open})=><Remote phone={()=>open({panel:'settings',settingsPage:'phone'})}/>,
} satisfies RendererExtension
