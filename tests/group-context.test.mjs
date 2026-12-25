import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGroupHistory, groupBudgetRoute, fitGroupHistory, isGroupContextError } from '../group-talk.js';

test('profile limits and tokenizer must belong to the route used for generation', () => {
  const profile = { id:'p', model:'gpt-4.1', api:'custom', preset:'other' };
  const ctx = {
    generateRaw() {}, mainApi:'openai', getChatCompletionModel:()=>'gpt-4o',
    chatCompletionSettings:{ openai_max_context:9000, chat_completion_source:'openai' },
    extensionSettings:{ connectionManager:{ profiles:[profile] } },
    CONNECT_API_MAP:{ custom:{ selected:'openai', source:'custom' } },
    getPresetManager:()=>({ getCompletionPresetByName:()=>({ openai_max_context:12000 }) }),
  };
  const list = [{ id:'gpt-4o', context_length:8000 }];
  assert.equal(groupBudgetRoute(ctx,null,false,list).limit,8000);
  assert.equal(groupBudgetRoute(ctx,profile,false,list).limit,0);
  assert.equal(groupBudgetRoute(ctx,profile,true,list).limit,12000);
  profile.context_length = 10000;
  assert.equal(groupBudgetRoute(ctx,profile,true,list).limit,10000);
  assert.deepEqual(groupBudgetRoute(ctx,{ id:'missing' },true,list),{});
  profile.model = 'unknown';
  assert.equal(groupBudgetRoute(ctx,profile,false,list).tokenizer,'');
  profile.exclude = ['model'];
  assert.deepEqual(groupBudgetRoute(ctx,profile,true,list),{});
});

const makeMessages = rows => [{ role:'system',content:'fixed' },
  { role:'user',content:rows.join('\n\n')+'\n\nlatest' }];
const tokens = ms => 3 + ms.reduce((n,m)=>n+3+(m.role ? 1 : 0)+m.content.length,0);

test('independent budgets keep complete turns, quoted source and latest turn without editing history',async()=>{
  const saved = Array.from({length:320},(_,i)=>({ role:'assistant',speakerKey:'c'+i%3,
    content:i+' 💭한글\r\n'+'字'.repeat(i%23) }));
  saved.push({role:'user',content:'latest'},{loading:true});
  const before = structuredClone(saved);
  await Promise.all([20,80,160,320].map(async n=>{
    const rows = getGroupHistory(saved,n,'latest').map(m=>m.content);
    assert.equal(rows.length,n);
    const quoted = 2;
    const output = 120;
    const base = {rows,quoteIndex:quoted,output,makeMessages};
    for (const k of [1,5,Math.floor(n/2),n-2]) {
      const expected = k<=quoted ? rows.slice(k) : [rows[quoted],...rows.slice(k+1)];
      const limit = tokens(makeMessages(expected))+output;
      const fit = await fitGroupHistory({...base,limit,count:tokens});
      assert.equal(fit.blocked,false);
      assert.deepEqual(fit.rows,expected);
      assert.equal(fit.tokens,limit-output);
    }
    assert.equal((await fitGroupHistory({...base,limit:output+5,count:tokens})).blocked,true);
    for(const limit of [0,1000000]) {
      const fit = await fitGroupHistory({...base,limit,count:()=>assert.fail('unexpected measurement')});
      assert.equal(fit.rows,rows);
    }
    assert.equal((await fitGroupHistory({...base,limit:200})).rows,rows);
    const manual = await fitGroupHistory({...base,manualLimit:3});
    assert.deepEqual(manual.rows,[rows[quoted],...rows.slice(-2)]);
    const cancel = new DOMException('stop','AbortError');
    await assert.rejects(fitGroupHistory({...base,limit:200,count:()=>{throw cancel;}}),e=>e===cancel);
  }));
  assert.deepEqual(saved,before);
});

test('a context rejection needs explicit evidence, including when wrapped',()=>{
  assert.equal(isGroupContextError({status:400,message:'Bad Request'}),false);
  assert.equal(isGroupContextError({status:400,code:'invalid_json'}),false);
  assert.equal(isGroupContextError({cause:{code:'context_length_exceeded'}}),true);
  assert.equal(isGroupContextError({code:'ERR_BAD_REQUEST',response:{data:{error:{code:'context_window_exceeded'}}}}),true);
  assert.equal(isGroupContextError({name:'AbortError',cause:{code:'context_length_exceeded'}}),false);
});
