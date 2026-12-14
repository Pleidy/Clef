#!/usr/bin/env node
import { homedir } from 'node:os'
import { dataDirectory, dataVariable } from '@clef/product'
import { runService } from './lifecycle/service.ts'

const directory = process.env[dataVariable] ?? dataDirectory(homedir())
await runService(directory, import.meta.filename)
