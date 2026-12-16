import React from 'react';
import {fireEvent,render} from '@testing-library/react-native';
import {it,expect,jest} from '@jest/globals';
import PollCard from '../src/components/PollCard';
import {PollService} from '../src/services/poll.service';
import type {Poll} from '../src/types';

it('moves a sign-up and refreshes availability',async()=>{
  const poll = {id:'list',question:'[Task signup] Lunch',is_anonymous:false,is_quiz:false,total_votes:1,closed:false,
    options:[{id:'1',text:'Soup',vote_count:1,voter_ids:['alice']},{id:'2',text:'Bread',vote_count:0,voter_ids:[]}]} as Poll;
  const api = jest.spyOn(PollService,'votePoll').mockResolvedValue({...poll,options:[
    {...poll.options[0],vote_count:0,voter_ids:[]},{...poll.options[1],vote_count:1,voter_ids:['alice']}]});
  try {
    const view = await render(<PollCard poll={poll} currentUserId="alice"/>);
    expect(view.getByText(/1 unclaimed/)).toBeTruthy();
    await fireEvent.press(view.getByText('Bread'));
    expect(api).toHaveBeenCalledWith('list','2');
    expect(view.getByRole('button',{selected:true,name:/Bread/})).toBeTruthy();
  } finally {api.mockRestore();}
});
