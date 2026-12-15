import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import SearchScreen from '../src/components/SearchScreen';
import api from '../src/services/api';
import OfflineStorageService from '../src/services/offlineStorage';
import type { Message } from '../src/types';
import { FakeServer, uninstallFakeServer } from '../test/helpers/fakeServer';

const CHAT = 'chat_alice_bob_101';
const ALICE = 'usr_alice_001';

/** A message as the backend's search route answers it. */
function message(overrides: Record<string, unknown> = {}) {
  return {
    id: 'msg_1',
    chat_id: CHAT,
    sender_id: ALICE,
    type: 'TEXT',
    content_text: 'The deploy plan is ready',
    is_edited: false,
    is_deleted: false,
    status: 'SENT',
    created_at: '2026-11-29T10:00:00.000Z',
    updated_at: '2026-11-29T10:00:00.000Z',
    sender: { id: ALICE, username: 'alice', display_name: 'Alice' },
    ...overrides,
  };
}

/**
 * The search screen is where the user finds out what the search can and
 * cannot do, so the screen has to tell the truth about all three: the
 * messages it shows, the failures it reports and the encrypted conversations
 * it cannot look into.
 */
describe('mobile search screen', () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
    server.install();
    api.setToken('token-1');
  });

  afterEach(() => {
    uninstallFakeServer();
  });

  it('searches opened copies beyond the first page without sending the query or plaintext', async () => {
    const chat = 'encrypted';
    const path = '/chats/'+chat+'/messages?limit=50';
    const cached = ['older','removed','changed','expired','missing'].map(id => message({
      id, chat_id:chat, ciphertext_payload:'envelope-'+id, content_text:'Private tulip '+id,
    }) as Message);
    await OfflineStorageService.saveMessagesLocally(ALICE,cached);
    const blank = cached.map(row=>({...row,content_text:''}));
    server.reply('GET',path,200,{messages:[
      {...blank[1],is_deleted:true}, {...blank[2],ciphertext_payload:'edited'},
      {...blank[3],expires_at:'2020-01-01 00:00:00'},
    ],has_more:true,next_cursor:'older/page'});
    server.reply('GET',path+'&cursor=older%2Fpage',200,{messages:[blank[0]],has_more:false});
    const screen=await render(<SearchScreen scopeChatId={chat} deviceSearch={{userId:ALICE}} />);
    expect(screen.queryByTestId('search-mode-semantic')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('search-input'),'TULIP');
    await waitFor(()=>expect(screen.getByTestId('search-result-older')).toHaveTextContent(/Private tulip older$/));
    expect(screen.getByTestId('search-result-count')).toHaveTextContent('1 result');
    expect(server.requests).toHaveLength(2);
    expect(JSON.stringify(server.requests).toLowerCase()).not.toContain('tulip');
  });

  it('can extend device-only search beyond six pages without transmitting the search term', async () => {
    const chat = 'deep';
    const path = '/chats/'+chat+'/messages?limit=50';
    const row = message({id:'old',chat_id:chat,ciphertext_payload:'sealed',content_text:'daffodil'}) as Message;
    for (let i=0;i<7;i++) {
      server.reply('GET',path+(i ? '&cursor='+i : ''),200,{
        messages:[i===6 ? {...row,content_text:''} : {...row,id:'other'+i,ciphertext_payload:'other'+i,content_text:''}],
        has_more:i<6,next_cursor:String(i+1),
      });
    }
    const screen=await render(<SearchScreen scopeChatId={chat} deviceSearch={{userId:ALICE,opened:[row]}} />);
    await fireEvent.press(screen.getByText('Include older messages'));
    await fireEvent.changeText(screen.getByTestId('search-input'),'daffodil');
    await waitFor(()=>expect(screen.getByTestId('search-result-old')).toHaveTextContent(/daffodil$/));
    expect(server.requests).toHaveLength(7);
    expect(JSON.stringify(server.requests)).not.toContain('daffodil');
  });

  it('does not fall back to server search when private history is unavailable', async () => {
    const chat='private-unavailable';
    await OfflineStorageService.saveMessageLocally(ALICE,message({
      chat_id:chat,ciphertext_payload:'sealed',content_text:'private word',
    }) as Message);
    server.reply('GET','/chats/'+chat+'/messages?limit=50',403,{error:'Access ended'});
    const screen=await render(<SearchScreen scopeChatId={chat} deviceSearch={{userId:ALICE}} />);
    await fireEvent.changeText(screen.getByTestId('search-input'),'private word');
    await waitFor(()=>expect(screen.getByTestId('search-error')).toBeTruthy());
    expect(screen.queryByTestId('search-result-msg_1')).toBeNull();
    expect(server.requests).toHaveLength(1);
    expect(JSON.stringify(server.requests)).not.toContain('private word');
  });

  it('renders the messages the server answered with', async () => {
    server.reply('GET', '/messages/search?q=deploy', 200, {
      messages: [
        message(),
        message({
          id: 'msg_2',
          content_text: 'Deploy at noon?',
          sender: { id: 'usr_bob_002', username: 'bob', display_name: 'Bob' },
        }),
      ],
    });

    const screen = await render(<SearchScreen />);

    await fireEvent.changeText(screen.getByTestId('search-input'), 'deploy');

    await waitFor(
      () => {
        expect(screen.getByTestId('search-result-msg_1')).toBeTruthy();
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('search-result-msg_1')).toHaveTextContent(
      /The deploy plan is ready/,
    );
    expect(screen.getByTestId('search-result-msg_1')).toHaveTextContent(/Alice/);
    expect(screen.getByTestId('search-result-msg_2')).toHaveTextContent(
      /Deploy at noon\?/,
    );
    expect(screen.getByTestId('search-result-msg_2')).toHaveTextContent(/Bob/);

    // One request, with the query the user typed.
    expect(server.requestsFor('GET', '/messages/search?q=deploy')).toHaveLength(1);
    expect(screen.getByTestId('search-result-count')).toHaveTextContent(/2 results/);
  });

  it('says out loud that encrypted messages are not searched', async () => {
    const screen = await render(<SearchScreen />);

    // The limit is stated before the user even searches: a search that
    // silently skipped the encrypted conversations would look complete.
    expect(screen.getByTestId('search-plaintext-note')).toHaveTextContent(
      /Search covers unencrypted messages only/,
    );
    expect(screen.getByTestId('search-plaintext-note')).toHaveTextContent(
      /Encrypted \(E2EE\) message contents stay on your devices and are not searched here\./,
    );
  });

  it('shows the empty state when the server has no match', async () => {
    server.reply('GET', '/messages/search?q=deploy', 200, { messages: [] });

    const screen = await render(<SearchScreen />);

    await fireEvent.changeText(screen.getByTestId('search-input'), 'deploy');

    await waitFor(
      () => {
        expect(screen.getByTestId('search-empty')).toBeTruthy();
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('search-empty')).toHaveTextContent(/No messages found/);
    // Nothing is invented to fill the empty list.
    expect(screen.queryByTestId('search-result-msg_1')).toBeNull();
    expect(screen.queryByTestId('search-error')).toBeNull();
  });

  it('shows the error state when the server refuses the search', async () => {
    server.reply('GET', '/messages/search?q=deploy', 500, {
      error: 'Search is temporarily unavailable',
    });

    const screen = await render(<SearchScreen />);

    await fireEvent.changeText(screen.getByTestId('search-input'), 'deploy');

    await waitFor(
      () => {
        expect(screen.getByTestId('search-error')).toBeTruthy();
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('search-error')).toHaveTextContent(
      /Search is temporarily unavailable/,
    );
    // A failed search shows no rows at all — a failure is not "no matches".
    expect(screen.queryByTestId('search-result-msg_1')).toBeNull();
    expect(screen.queryByTestId('search-empty')).toBeNull();
  });

  it('shows a loading state while the search is in flight', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.on('GET', '/messages/search?q=deploy', async () => {
      await gate;
      return { status: 200, body: { messages: [message()] } };
    });

    const screen = await render(<SearchScreen />);

    await fireEvent.changeText(screen.getByTestId('search-input'), 'deploy');

    expect(screen.getByTestId('search-loading')).toBeTruthy();

    await act(async () => {
      release();
    });

    await waitFor(
      () => {
        expect(screen.getByTestId('search-result-msg_1')).toBeTruthy();
      },
      { timeout: 5000 },
    );
    expect(screen.queryByTestId('search-loading')).toBeNull();
  });

  it('scopes the search to the chat it was given', async () => {
    server.reply('GET', `/messages/search?q=deploy&chatId=${CHAT}`, 200, {
      messages: [],
    });

    const screen = await render(<SearchScreen scopeChatId={CHAT} />);

    await fireEvent.changeText(screen.getByTestId('search-input'), 'deploy');

    await waitFor(
      () => {
        expect(server.requestsFor('GET', `/messages/search?q=deploy&chatId=${CHAT}`))
          .toHaveLength(1);
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('search-scope-badge')).toHaveTextContent(/THIS CHAT/);
  });

  it('sends the search again when the user asks to try again', async () => {
    server.reply('GET', '/messages/search?q=deploy', 503, {
      error: 'Search is temporarily unavailable',
    });

    const screen = await render(<SearchScreen />);

    await fireEvent.changeText(screen.getByTestId('search-input'), 'deploy');

    await waitFor(
      () => {
        expect(screen.getByTestId('search-error')).toBeTruthy();
      },
      { timeout: 5000 },
    );

    await fireEvent.press(screen.getByTestId('search-retry'));

    await waitFor(
      () => {
        expect(server.requestsFor('GET', '/messages/search?q=deploy')).toHaveLength(2);
      },
      { timeout: 5000 },
    );
  });
});
