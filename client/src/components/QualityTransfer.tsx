import {useQualityTransfer, type TransferProps} from '../services/useQualityTransfer';

export function QualityTransfer(props:TransferProps) {
  const transfer = useQualityTransfer(props);
  return <details className="mt-3 text-sm text-slate-200">
    <summary className="cursor-pointer text-sky-300">Transfer photo quality between devices</summary>
    <p className="my-2">Use the same private key on both devices. Only photo quality is saved. Keep the key separately before closing settings.</p>
    <fieldset disabled={transfer.busy}>
      <input className="w-full p-2 bg-slate-900 rounded" aria-label="Private settings key" placeholder="Private settings key"
        autoComplete="off" spellCheck={false} value={transfer.key} onChange={e=>transfer.change(e.target.value)}/>
      <div className="flex flex-wrap gap-4 py-2 text-sky-300">
        {!transfer.key && <button type="button" onClick={transfer.generate}>Generate key</button>}
        {(['Check','Save','Apply','Remove'] as const).map(action=>
          (!transfer.remote && (action==='Apply'||action==='Remove')) ? null :
          <button key={action} type="button" onClick={()=>{
            if (action!=='Remove'||window.confirm('Remove the saved photo quality from your account?')) void transfer.run(action);
          }}>{action}</button>)}
      </div>
    </fieldset>
    <p role="status">{transfer.notice}</p>
  </details>;
}
