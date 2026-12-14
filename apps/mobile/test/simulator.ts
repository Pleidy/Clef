import { verifyVectors } from './vectors'
import { registerRootComponent } from 'expo'
import { App } from '../src/App'

verifyVectors()
registerRootComponent(App)
