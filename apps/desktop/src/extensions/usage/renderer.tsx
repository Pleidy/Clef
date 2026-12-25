import { lazy } from 'react'
import { Gauge } from '@clef/desktop-ui'
import { manifest } from './manifest'

export default {manifest,Icon:Gauge,Page:lazy(()=>import('../../renderer/usage'))}
