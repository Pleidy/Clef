import { join } from 'node:path'
import { connectUnix, type WireSession } from '@clef/wire'

export function extensionControl(directory:string,id:string,version:()=>number) {
  const path=join(directory,'com.clef.extensions.v1.sock')
  let retry:(()=>void)|undefined
  let cancel:(()=>void)|undefined
  return {
    reconnect(){retry?.()},
    cancel(){cancel?.()},
    async apply(enabled:boolean,clear=false){
      const result=Promise.withResolvers<boolean>()
      let link:WireSession|undefined
      const timer=setTimeout(()=>result.reject(Error('engine timeout')),10000)
      cancel=()=>result.resolve(false)
      const send=()=>{
        link?.close()
        const requested=version()
        void connectUnix(path,{
          onMessage(data,source){
            const reply=data as {version:number;enabled:boolean;ok:boolean}
            if(source!==link||requested!==version()||reply.version!==requested)return
            if(reply.ok&&reply.enabled===enabled)result.resolve(true)
            else result.reject(Error('engine apply failed'))
          },
        }).then(session=>{
          if(retry!==send||requested!==version())return session.close()
          link?.close()
          link=session
          link.send({id,version:requested,clear})
        },()=>{ /* The shell connection signals when the engine returns. */ })
      }
      retry=send
      send()
      try{return await result.promise}
      finally{
        clearTimeout(timer)
        link?.close()
        retry=cancel=undefined
      }
    },
  }
}

export async function connectedClients(directory:string,id:string){
  const response=Promise.withResolvers<number>()
  const link=await connectUnix(join(directory,'com.clef.extensions.v1.sock'),{
    onMessage(data){response.resolve((data as {connected:number}).connected)},
  }).catch(()=>undefined)
  if(!link)return 0
  void link.closed.then(()=>response.resolve(0))
  link.send({id,inspect:true})
  return response.promise.finally(()=>link.close())
}
