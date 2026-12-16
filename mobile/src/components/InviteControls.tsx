import React, { useRef, useState } from 'react';
import { Alert, Button, StyleSheet, Text, TextInput, View } from 'react-native';
import api from '../services/api';

type Applicant = { digest: string; username: string; display_name: string };

export function inviteCode(input: string, origin: string) {
  const value = input.trim();
  const prefix = origin + '/#join=';
  const code = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  return /^[\w-]{43}$/.test(code) ? code : null;
}

export default function InviteControls({ admin }: {
  admin?: { id: string; channel: boolean; refresh: () => Promise<void> };
}) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState('');
  const [lifetime, setLifetime] = useState(86400);
  const [people, setPeople] = useState<Applicant[] | null>(null);
  const [issued,setIssued] = useState('');
  const [links,setLinks] = useState<{digest:string;expires:number}[]>([]);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const path = '/chats/' + encodeURIComponent(admin?.id ?? '');

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    try { await action(); }
    catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to complete the request.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function action(title: string, task: () => Promise<void>) {
    return <Button title={title} disabled={busy} color="#24689d" onPress={() => run(task)} />;
  }
  return <View style={styles.panel}>
    <Button color="#24689d" disabled={busy}
      title={open ? 'Hide options' : admin ? 'Manage group access' : 'Join by invitation'}
      onPress={() => { setOpen(!open); setNotice(''); setLink(''); setPeople(null); setLinks([]); setSeconds(null); }} />
    {open && (admin ? <>
      <Text style={styles.text}>Invite lifetime</Text>
      <View style={styles.row}>
        {([900, 3600, 86400] as const).map(value =>
          <Button key={value} title={value === 900 ? '15 min' : value === 3600 ? '1 hour' : '24 hours'}
            color={lifetime === value ? '#24689d' : '#485665'} disabled={busy}
            accessibilityState={{selected:lifetime === value}}
            onPress={() => { setLifetime(value); setLink(''); }} />)}
      </View>
      {action('Create single-use invite', async () => {
        const { code,digest } = await api.call<{ code: string;digest?:string }>('POST', path + '/invites', {lifetime});
        setIssued(digest?.slice(0,8) ?? '');
        setLink(api.getApiOrigin() + '/#join=' + code);
      })}
      {!!link && <>
        <Text style={styles.text}>{issued && 'Link '+issued+' · '}Single use · Requires approval before expiry</Text>
        <Text selectable style={styles.text}>{link}</Text>
      </>}
      {action('Review join requests', async () => {
        const result = await api.call<{requests:Applicant[];links?:typeof links}>('GET',path+'/invites');
        setPeople(result.requests);
        setLinks(result.links ?? []);
      })}
      <Text style={styles.text}>Review requests to manage active links.</Text>
      {links.map(({digest,expires})=><View key={digest}>
        <Text style={styles.text}>Link {digest.slice(0,8)} · expires {new Date(expires*1000).toLocaleString()}</Text>
        <Button disabled={busy} title="Revoke link" color="#a44545" onPress={()=>Alert.alert(
          'Revoke link '+digest.slice(0,8)+'?', 'This also cancels its pending request.',[
            {text:'Cancel',style:'cancel'},
            {text:'Revoke',style:'destructive',onPress:()=>void run(async()=>{
              await api.call('DELETE',path+'/invites/'+encodeURIComponent(digest));
              setLink('');
              setLinks(items=>items.filter(item=>item.digest!==digest));
              setPeople(items=>items?.filter(item=>item.digest!==digest) ?? null);
            })},
          ])}/>
      </View>)}
      {people?.length === 0 && <Text style={styles.text}>No pending requests</Text>}
      {people?.map(person => <View key={person.digest}>
        <Text style={styles.text}>{person.display_name} (@{person.username})</Text>
        <View style={styles.row}>
          {[true, false].map(approve => <View key={String(approve)}>
            {action(approve ? 'Approve' : 'Decline', async () => {
              await api.call('PUT', path + '/invites', { digest: person.digest, approve });
              setPeople(list => list?.filter(p => p.digest !== person.digest) ?? null);
              setLinks(items=>items.filter(item=>item.digest!==person.digest));
              if (approve) await admin.refresh();
            })}
          </View>)}
        </View>
      </View>)}
      {!admin.channel && action('Check slow mode', async () => {
        setSeconds((await api.call<{ seconds: number }>('GET', path + '/slow-mode')).seconds);
      })}
      {seconds !== null && <>
        <Text style={styles.text}>Slow mode for members · {seconds ? seconds + ' seconds' : 'Off'}</Text>
        <View style={styles.row}>
          {[0, 10, 30, 60, 300, 3600].map(value => <View key={value}>
            {action(value ? value + 's' : 'Off', async () => {
              setSeconds((await api.call<{ seconds: number }>('PUT', path + '/slow-mode', { seconds: value })).seconds);
            })}
          </View>)}
        </View>
      </>}
    </> : <>
      <TextInput accessibilityLabel="Invitation link or code" placeholder="Invitation link or code"
        placeholderTextColor="#afc5d6" style={styles.text} value={link} editable={!busy}
        autoCapitalize="none" autoCorrect={false} onChangeText={setLink} />
      {action('Request to join', async () => {
        const code = inviteCode(link, api.getApiOrigin());
        if (!code) return setNotice('Enter a valid invitation for this server.');
        await api.call('POST', '/group-invites/request', { code });
        setLink('');
        setNotice('Request sent. An administrator must approve it.');
      })}
    </>)}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.text}>{notice}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 10, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  text: { color: '#e8f1fa', paddingVertical: 6, fontSize: 15 },
});
