import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi} from 'vitest';
import {PollCard} from '../src/components/PollCard';
import {ApiService} from '../src/services/api';
import type {Poll} from '../src/types';

it('shows unclaimed tasks and waits for a confirmed sign-up',async()=>{
  const poll = {id:'list',question:'[Task signup] Lunch',is_anonymous:false,is_quiz:false,total_votes:0,closed:false,
    options:[{id:'1',text:'Soup',vote_count:0,voter_ids:[]},{id:'2',text:'Bread',vote_count:0,voter_ids:[]}]} as Poll;
  const api = vi.spyOn(ApiService,'votePoll').mockResolvedValue({poll:{...poll,options:[
    {...poll.options[0],vote_count:1,voter_ids:['alice']},poll.options[1]]}});
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async()=>root.render(<PollCard poll={poll} currentUserId="alice"/>));
    expect(host.textContent).toContain('2 unclaimed');
    await act(async()=>host.querySelector('button')!.click());
    expect(api).toHaveBeenCalledWith('list','1');
    expect(host.textContent).toContain('1 unclaimed');
    expect(host.textContent).toContain('Your task');
  } finally {await act(async()=>root.unmount()); api.mockRestore();}
});
