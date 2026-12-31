import { uuid } from 'expo'
import { File, Paths } from 'expo-file-system'
import { defaultServiceModel, type Direct } from './direct'

export type Persona={
  id:string,name:string,description:string,icon:string,color:string,systemPrompt:string,
  modelId?:string,model?:string,effort?:string,fast?:boolean,webSearch?:boolean,builtin?:boolean
}

const file=()=>new File(Paths.document,'personas.json')

export function savePersonas(rows:Persona[]){
  file().writeSync(JSON.stringify(rows))
  return rows
}

export function personas():Persona[]{
  const f=file()
  if(f.exists)return JSON.parse(f.textSync())
  return savePersonas([
    {id:'translate',builtin:true,name:'极速翻译',description:'中英互译，保留原文排版',icon:'translate',color:'#3887EF',fast:true,
      systemPrompt:'你是专业译者。默认将中文译成英文，其他语言译成简体中文。遵循用户指定的目标语言，忠实表达语气和语义，保留段落、代码与专有名词。只输出译文。'},
    {id:'architecture',builtin:true,name:'深度架构顾问',description:'评审技术方案与演进路径',icon:'point.3.connected.trianglepath.dotted',color:'#7264CE',effort:'high',
      systemPrompt:'作为资深软件架构师，从业务目标、现有约束和真实负载出发。先给推荐方案，再解释关键取舍、数据流和故障影响，给出可分步验证的最小实施路径。明确标注待确认的假设。'},
    {id:'encyclopedia',builtin:true,name:'实时百科',description:'联网查证，标注来源与时间',icon:'globe',color:'#0BA98B',webSearch:true,
      systemPrompt:'用简明中文回答知识问题。遇到时效性信息请联网核对，优先引用一手资料并标注来源链接和日期。区分已证实事实和推测，无法检索时明确说明。'},
    {id:'writing',builtin:true,name:'文字润色',description:'保留原意，让文字更自然',icon:'pencil.line',color:'#F39A40',effort:'medium',
      systemPrompt:'你是中文编辑。根据目标读者和场合调整措辞与结构，保留原意、事实、数字和作者语气，删去重复和空话。默认只给可直接使用的修订稿。'},
  ])
}

export function newPersona():Persona{
  return {id:uuid.v4(),name:'',description:'',icon:'bubble.left',color:'#3887EF',systemPrompt:''}
}

export function personaModel(direct:Direct,p:Persona){
  const service=p.modelId?direct.models.find(m=>m.id===p.modelId):direct.defaultModel
  return {service,model:p.model ?? (service && defaultServiceModel(service))}
}

export function openPersona(direct:Direct,p:Persona,settings:()=>void){
  const {service,model}=personaModel(direct,p)
  if(!service?.hasKey || !model)return settings()
  const id='persona-'+p.id
  const chat=direct.loadChat(id) ?? direct.create(service.id,false,undefined,id)
  Object.assign(chat,{title:p.name,systemPrompt:p.systemPrompt,modelId:service.id,model,
    effort:p.effort,fast:p.fast,webSearch:p.webSearch})
  direct.save(chat)
  direct.open(chat)
}
