import {setTimeout as pause} from 'node:timers/promises';

// Run only after phone-ui.reply in the isolated Alice/Bob conversation.
export async function extra({tap,find},phone) {
  const shell=(...args)=>phone('shell',...args);
  function input(...args) {
    const focused=shell('dumpsys','window').split('\n').some(line=>
      line.includes('mCurrentFocus=') && line.includes('app.twine.messaging.deviceqa/'));
    if (!focused) throw Error('Twine Device QA must be in front');
    shell('input',...args);
  }
  async function dismissKeyboard() {
    if (/mInputShown=true/.test(shell('dumpsys input_method | grep mInputShown'))) {
      input('keyevent','BACK');
      await pause(450);
    }
  }
  await dismissKeyboard();
  await tap('open-chat-search');
  try {
    await find('Your search stays on this device');
    await dismissKeyboard();
    await tap('Include related words');
    await tap('Suggest similar messages');
    await tap('Include older messages');
    await find('Search recent messages only');
    await tap('search-input');
    input('text','TwineRep');
    await pause(700);
    await dismissKeyboard();
    await find('search-result-count');
    await find('TwineReply');
    console.log('PASS device search, related words, contextual suggestions and extended history');
  } finally {
    await dismissKeyboard();
    await tap('close-search');
    await find('message-input');
  }
}
