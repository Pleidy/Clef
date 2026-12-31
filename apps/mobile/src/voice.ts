// Consume complete sentences once. The unfinished suffix stays with the next delta.
export function speechSentences(text:string,final=false){
  const parts=text.split(/(?<=[。！？!?\n])|(?<=\.)\s+/)
  const rest=final?'':parts.at(-1) ?? ''
  if(!final)parts.pop()
  const complete=!final && /[。！？!?\n]$/.test(rest)
  if(complete)parts.push(rest)
  return {sentences:parts.map(s=>s.trim()).filter(Boolean),rest:complete?'':rest}
}
