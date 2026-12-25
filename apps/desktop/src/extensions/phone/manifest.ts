import type { Manifest } from '../manifest'

export const manifest = {
  id:'phone',
  name:['手机与中继', 'Phone & relay'],
  summary:['在同一局域网或组网内配对，外出时通过中继连接。', 'Pair on a LAN or overlay network, then use the relay when away.'],
  keywords:'扫码 配对 设备 pairing relay',
  requires:[],
  data:{
    files:['phones.json', 'phones.json.new', 'relay-devices.json', 'relay-devices.json.tmp', 'phone-https.json'],
    settings:['phonePort', 'pairedPhones', 'relay'],
    services:['device', 'relay'],
    storage:['clef:phone-note:*'],
    description:['将删除手机配对、备注、中继配置和相关密钥。再次连接时需要重新配对。', 'This deletes pairings, notes, relay settings and keys. You’ll need to pair again.'],
  },
} as const satisfies Manifest
