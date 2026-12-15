// Copy this server-only module into a landing project. Never import it in browser code.
export async function forwardLead(env, lead, send=fetch) {
  const base=env.LANDING_CRM_URL?.trim(),token=env.LANDING_CRM_TOKEN?.trim();
  if(!base&&!token)return false;
  if(!base||!token||token.length<32)throw Error('CRM configuration incomplete.');
  const url=new URL(base);
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Invalid CRM origin.');
  const payload={...lead,source:env.LANDING_CRM_SOURCE?.trim()||lead.source,landing:env.LANDING_CRM_NAME?.trim()||lead.landing};
  let response;
  try{
    response=await send(url.origin+'/api/intake',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
    const result=await response.json();
    if(!response.ok||result.ok!==true)throw Error('CRM rejected request.');
  }catch{throw Error('CRM delivery could not be confirmed.');}
  return true;
}