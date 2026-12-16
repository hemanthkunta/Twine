import React from 'react';
import {Download, Smartphone} from 'lucide-react';

// Set these together only after verifying the signed APK for this exact tag.
export function androidRelease(tag?:string, digest?:string) {
    if (!tag || !/^android-v\d+\.\d+\.\d+(?:-preview\.\d+)?$/.test(tag) ||
        !digest || !/^[a-f0-9]{64}$/i.test(digest)) return null;
    return {
        url:'https://github.com/hemanthkunta/Twine/releases/download/'+tag+'/Twine.apk',
        version:tag.slice('android-v'.length), digest,
    };
}

// No environment variable can opt a build into public distribution.
export function AndroidDownload({release=null}:{release?:ReturnType<typeof androidRelease>}) {
    const action = <><Download aria-hidden="true" className="w-4 h-4"/>Download APK</>;
    const button = 'flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-3.5 py-3 text-xs font-bold';
    return <section aria-label="Twine for Android"
        className="mt-2 rounded-2xl border border-emerald-400/25 bg-gradient-to-r from-[#071c1e] to-[#0f111a] p-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2.5">
                <span className="shrink-0 rounded-xl border border-emerald-400/30 bg-emerald-400/10 p-2 text-emerald-300">
                    <Smartphone aria-hidden="true" className="h-4 w-4"/>
                </span>
                <div className="text-xs">
                    <h3 className="flex flex-wrap items-center gap-1.5 font-bold text-white">Twine mobile
                        <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 text-[10px] text-emerald-300">Android</span>
                    </h3>
                    <p className="text-[#aabed1]">{release ? 'Version '+release.version+' · GitHub' : 'Signed APK coming soon'}</p>
                </div>
            </div>
            {release ? <a className={button+' bg-gradient-to-r from-emerald-400 to-cyan-300 text-slate-950 hover:brightness-110'}
                href={release.url} referrerPolicy="no-referrer">{action}</a> :
                <button type="button" disabled className={button+' bg-slate-800 text-slate-400 cursor-not-allowed'}>{action}</button>}
        </div>
        {release && <details className="mt-2 text-xs text-emerald-200">
            <summary className="cursor-pointer">APK checksum (SHA-256)</summary>
            <code className="select-all break-all">{release.digest}</code>
        </details>}
    </section>;
}
