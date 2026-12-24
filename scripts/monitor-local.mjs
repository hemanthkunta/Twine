// Print one JSON object per gateway. Each pass waits for the previous pass.
const key=process.env.TWINE_LOCAL_MONITOR_KEY
if(!key || key.length<32) throw Error('Set TWINE_LOCAL_MONITOR_KEY on monitor and gateways first')
const ports=[...new Set((process.env.TWINE_LOCAL_PORTS??'4000').split(',').map(Number))]
if(ports.length>16 || ports.some(p=>!Number.isInteger(p)||p<1024||p>65535))throw Error('Invalid local gateway ports')
const once=process.argv.includes('--once')
const previous=new Map()
async function sample(port){
  let metrics
  try{
    const response=await fetch('http://127.0.0.1:'+port+'/api/local-operations',{
      signal:AbortSignal.timeout(5000),redirect:'error',headers:{Authorization:'Bearer '+key}})
    if(response.status===404)metrics={issues:['monitor-disabled-or-unauthorized']}
    else {
      const data=await response.json()
      if(!Array.isArray(data.issues))throw Error()
      metrics=data
    }
  }catch{metrics={issues:['gateway-unreachable']}}
  const issues=metrics.issues.join(',')
  const transition=previous.get(port)===issues?'unchanged':issues?'alert':previous.has(port)?'recovered':'healthy'
  previous.set(port,issues)
  console.log(JSON.stringify({time:new Date().toISOString(),port,transition,metrics}))
  if(once && issues)process.exitCode=1
}
do{
  await Promise.all(ports.map(sample))
  if(!once)await new Promise(resolve=>setTimeout(resolve,15000))
}while(!once)
