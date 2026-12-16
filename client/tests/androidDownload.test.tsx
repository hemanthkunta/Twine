import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {AndroidDownload,androidRelease} from '../src/components/AndroidDownload';

it('keeps unreleased, incomplete and unsafe Android downloads inactive',()=>{
    expect(androidRelease('../other','f'.repeat(64))).toBeNull();
    expect(androidRelease('android-v1.0.0','bad')).toBeNull();
    const html=renderToStaticMarkup(<AndroidDownload/>);
    expect(html).toContain('disabled');
    expect(html).not.toContain('href=');
});

it('links to a versioned Twine asset and shows the exact digest',()=>{
    const sha='a1'.repeat(32);
    const html=renderToStaticMarkup(<AndroidDownload release={androidRelease('android-v1.0.0-preview.1',sha)}/>);
    expect(html).toContain('https://github.com/hemanthkunta/Twine/releases/download/android-v1.0.0-preview.1/Twine.apk');
    expect(html).toContain(sha);
});
