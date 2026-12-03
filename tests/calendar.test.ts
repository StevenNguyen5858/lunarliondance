import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availabilityRoster, freezeRosters, handleEventRoutes, memberProjection, publicProjection, setOwnAvailability, shiftSeriesTime, trimRule, validateEvent } from '../server/events';
import { cacheOccurrence, type GoogleEvent } from '../server/calendar';
import { louisvilleInstant, parseRecurrence, recurrenceRule, rsvpIsOpen } from '../shared/events';
import { type Actor, type Env } from '../server/platform';
import { testDatabase } from './d1';

function setup() {
  const db=testDatabase(['0001_identity.sql','0002_calendar.sql']);
  return {db,env:{DB:db as unknown as D1Database} as Env};
}
const actor:Actor={userId:'user',discordId:'333333333333333333',displayName:'Team member',email:null,roles:[],isAdmin:false,permissions:['member.active','portal.access','calendar.read']};
function futureEvent(overrides:Partial<GoogleEvent>={}):GoogleEvent {
  return {id:'event1',etag:'"etag1"',summary:'Member practice',description:'Private parking instructions',location:'Private location',status:'confirmed',start:{dateTime:new Date(Date.now()+86400000).toISOString()},end:{dateTime:new Date(Date.now()+90000000).toISOString()},...overrides};
}
function seedMember(db:ReturnType<typeof testDatabase>,discordId=actor.discordId,name='Member who never signed in'){
  db.sqlite.prepare('INSERT OR IGNORE INTO discord_roles(role_id,name,synced_at) VALUES(?,?,?)').run('222222222222222222','Team',new Date().toISOString());
  db.sqlite.prepare("INSERT OR IGNORE INTO role_permissions(role_id,permission) VALUES(?,'member.active')").run('222222222222222222');
  db.sqlite.prepare('INSERT INTO discord_members(discord_id,display_name,username,synced_at) VALUES(?,?,?,?)').run(discordId,name,'username',new Date().toISOString());
  db.sqlite.prepare('INSERT INTO discord_member_roles(discord_id,role_id) VALUES(?,?)').run(discordId,'222222222222222222');
}
function row(db:ReturnType<typeof testDatabase>){return {...db.sqlite.prepare('SELECT e.*,m.* FROM event_occurrences e JOIN event_metadata m ON m.google_id=e.metadata_id').get()!};}
function request(id:string,method:string,body:unknown){return new Request(`https://lunar.example/api/v1/events/${id}`,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
async function configureGoogle(env:Env,issuer:string){
  const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const key=await crypto.subtle.exportKey('pkcs8',pair.privateKey);
  env.GOOGLE_PRIVATE_KEY=`-----BEGIN PRIVATE KEY-----\n${Buffer.from(key).toString('base64')}\n-----END PRIVATE KEY-----`;
  env.GOOGLE_SERVICE_ACCOUNT_EMAIL=issuer;env.GOOGLE_CALENDAR_ID='private-calendar';
}

test('event defaults are confirmed, private, and RSVP enabled; invalid dates and blank titles are rejected',()=>{
  const value=validateEvent({title:'  Practice  ',start:'2027-01-12T18:00',end:'2027-01-12T19:00'});
  assert.equal(value.title,'Practice');assert.equal(value.status,'confirmed');assert.equal(value.visibility,'members');assert.equal(value.rsvpEnabled,true);assert.equal(value.recurrence,null);
  assert.throws(()=>validateEvent({title:' ',start:'2027-01-12T18:00',end:'2027-01-12T19:00'}),/blank/);
  assert.throws(()=>validateEvent({title:'Event',start:'2027-02-30T18:00',end:'2027-03-01T19:00'}),/valid date/);
  assert.throws(()=>validateEvent({title:'Event',start:'2027-01-12T18:00',end:'2027-01-12T19:00',visibility:'public'}),/public title/);
});

test('Louisville dates, DST gaps, all-day recurrence and timed recurrence ending dates round trip',()=>{
  assert.equal(louisvilleInstant('2027-01-01T18:00'),'2027-01-01T23:00:00.000Z');
  assert.equal(louisvilleInstant('2027-07-01T18:00'),'2027-07-01T22:00:00.000Z');
  assert.throws(()=>louisvilleInstant('2027-03-14T02:30'),/daylight saving/);
  const repeat={frequency:'WEEKLY' as const,interval:2,weekdays:['TU','TH'],until:'2027-07-01'};
  assert.deepEqual(recurrenceRule(repeat),['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;UNTIL=20270702T035959Z']);
  assert.equal(parseRecurrence(recurrenceRule(repeat))?.until,repeat.until);
  assert.equal(parseRecurrence(recurrenceRule(repeat,true))?.until,repeat.until);
  assert.match(recurrenceRule(repeat,true)[0],/UNTIL=20270701$/);
  assert.deepEqual(trimRule(['RRULE:FREQ=MONTHLY;COUNT=12'],'2027-07-01'),['RRULE:FREQ=MONTHLY;UNTIL=20270630']);
  assert.deepEqual(recurrenceRule({frequency:'MONTHLY',interval:1,weekdays:['MO'],monthWeek:-1,count:8}),['RRULE:FREQ=MONTHLY;INTERVAL=1;BYDAY=-1MO;COUNT=8']);
  assert.equal(shiftSeriesTime('2027-01-04T23:00:00Z','2027-07-05T22:00:00Z','2027-07-05T19:00',false),'2027-01-05T00:00:00.000Z');
});

test('a changed Google etag rejects an edit instead of overwriting external calendar changes',async()=>{
  const {db,env}=setup();const originalFetch=globalThis.fetch;
  try{
    const google=futureEvent();await cacheOccurrence(env,google,'seed');const event=row(db);const id=String(event['id']);
    await configureGoogle(env,'etag-test@example.iam.gserviceaccount.com');
    let patched=false;
    globalThis.fetch=async(input,options)=>{
      if(String(input).includes('oauth2.googleapis.com'))return new Response(JSON.stringify({access_token:'test',expires_in:3600}));
      if(options?.method==='PATCH')patched=true;
      return new Response(JSON.stringify({...google,etag:'"external-change"'}));
    };
    const data=validateEvent({title:'Updated title',start:google.start!.dateTime,end:google.end!.dateTime,location:google.location,instructions:google.description});
    await assert.rejects(handleEventRoutes(request(id,'PATCH',{event:data,etag:'"etag1"',scope:'occurrence'}),env,`/events/${id}`,{...actor,permissions:[...actor.permissions,'event.edit']}),/changed in Google/);
    assert.equal(patched,false);assert.equal(row(db)['title'],google.summary);
  }finally{globalThis.fetch=originalFetch;db.sqlite.close();}
});

test('rescheduling an entire recurring series preserves occurrence RSVP identities and the original master date',async()=>{
  const {db,env}=setup();const originalFetch=globalThis.fetch;
  try{
    const master:GoogleEvent={id:'series',etag:'"master1"',summary:'Practice',status:'confirmed',start:{dateTime:'2027-01-04T23:00:00Z'},end:{dateTime:'2027-01-05T00:00:00Z'},recurrence:['RRULE:FREQ=WEEKLY;INTERVAL=1;COUNT=2']};
    const old=[4,11].map(day=>{const start=`2027-01-${String(day).padStart(2,'0')}T23:00:00Z`;return {...master,id:`series_${day}`,etag:`"instance${day}"`,recurrence:undefined,recurringEventId:'series',originalStartTime:{dateTime:start},start:{dateTime:start},end:{dateTime:`2027-01-${String(day+1).padStart(2,'0')}T00:00:00Z`}};});
    db.sqlite.prepare('INSERT INTO calendar_sources(google_id,json,seen_generation) VALUES(?,?,?)').run('series',JSON.stringify(master),'seed');
    for(const item of old)await cacheOccurrence(env,item,'seed');
    const second=db.sqlite.prepare("SELECT * FROM event_occurrences WHERE google_id='series_11'").get()!;const id=String(second['id']);
    db.sqlite.prepare('INSERT INTO event_responses(event_id,discord_id,response,updated_at) VALUES(?,?,?,?)').run(id,actor.discordId,'yes',new Date().toISOString());
    await configureGoogle(env,'series-test@example.iam.gserviceaccount.com');
    let updated:GoogleEvent=master;let patch:Partial<GoogleEvent>|undefined;
    const replacements=old.map((item,index)=>({...item,id:`new_${index}`,etag:`"new${index}"`,start:{dateTime:`2027-01-${String(index===0?5:12).padStart(2,'0')}T00:00:00Z`},end:{dateTime:`2027-01-${String(index===0?5:12).padStart(2,'0')}T01:00:00Z`},originalStartTime:{dateTime:`2027-01-${String(index===0?5:12).padStart(2,'0')}T00:00:00Z`}}));
    globalThis.fetch=async(input,options)=>{
      const url=new URL(String(input));
      if(url.hostname==='oauth2.googleapis.com')return new Response(JSON.stringify({access_token:'test',expires_in:3600}));
      if(options?.method==='PATCH'){patch=JSON.parse(String(options.body));updated={...master,...patch,etag:'"master2"'};return new Response(JSON.stringify(updated));}
      if(url.pathname.endsWith('/instances'))return new Response(JSON.stringify({items:replacements}));
      if(url.pathname.endsWith('/events/series'))return new Response(JSON.stringify(updated));
      return new Response(JSON.stringify(url.searchParams.get('singleEvents')==='true'?{items:replacements}:{items:[updated],nextSyncToken:'new-token'}));
    };
    const data=validateEvent({title:'Practice',start:'2027-01-11T19:00',end:'2027-01-11T20:00',recurrence:{frequency:'WEEKLY',interval:1,count:2}});
    const response=await handleEventRoutes(request(id,'PATCH',{event:data,etag:second['etag'],scope:'series'}),env,`/events/${id}`,{...actor,permissions:[...actor.permissions,'event.edit']});
    assert.equal(response?.status,200);assert.equal(patch?.start?.dateTime,'2027-01-05T00:00:00.000Z');
    const preserved=db.sqlite.prepare('SELECT * FROM event_occurrences WHERE id=?').get(id)!;
    assert.equal(preserved['google_id'],'new_1');assert.equal(preserved['status'],'confirmed');
    assert.equal(db.sqlite.prepare('SELECT response FROM event_responses WHERE event_id=?').get(id)?.['response'],'yes');
  }finally{globalThis.fetch=originalFetch;db.sqlite.close();}
});

test('public event projection never falls back to private names, locations, instructions, or identities',()=>{
  const publicEvent=publicProjection({id:'opaque-id',title:'Private title',location:'Private location',instructions:'Internal note',arrival:'private',public_title:'Community celebration',public_location:'',public_description:'',start:'2027-01-01',end:'2027-01-02',all_day:1});
  assert.deepEqual(publicEvent,{id:'opaque-id',title:'Community celebration',location:'',description:'',start:'2027-01-01',end:'2027-01-02',allDay:true});
  assert.equal(JSON.stringify(publicEvent).includes('Private'),false);
});

test('public endpoint publishes only explicitly public, confirmed upcoming events',async()=>{
  const {db,env}=setup();
  try{
    for(const [id,status,visibility,days] of [['public','confirmed','public',1],['private','confirmed','members',1],['tentative','tentative','public',1],['canceled','cancelled','public',1],['past','confirmed','public',-1]] as const){
      await cacheOccurrence(env,futureEvent({id,status,start:{dateTime:new Date(Date.now()+days*86400000).toISOString()},end:{dateTime:new Date(Date.now()+days*86400000+3600000).toISOString()}}),'seed');
      db.sqlite.prepare('UPDATE event_metadata SET visibility=?,public_title=?,public_location=?,public_description=? WHERE google_id=?').run(visibility,'Approved public title','','',id);
    }
    db.sqlite.prepare('UPDATE calendar_state SET last_success=? WHERE id=1').run(new Date().toISOString());
    const result=await handleEventRoutes(new Request('https://lunar.example/api/v1/public/events'),env,'/public/events',null);
    const body=await result!.json() as {events:Array<{title:string;location:string;description:string}>};
    assert.equal(body.events.length,1);assert.equal(body.events[0].title,'Approved public title');assert.equal(body.events[0].location,'');assert.equal(body.events[0].description,'');
    assert.equal(JSON.stringify(body).includes('Private'),false);
  }finally{db.sqlite.close();}
});

test('never-authenticated active members appear; own Yes/No/withdraw responses are unique and survive rescheduling',async()=>{
  const {db,env}=setup();
  try{
    seedMember(db);await cacheOccurrence(env,futureEvent(),'first');
    let event=row(db);const id=String(event['id']);
    assert.deepEqual(await availabilityRoster(env,event),[{discordId:actor.discordId,displayName:'Member who never signed in',response:null}]);
    await setOwnAvailability(env,actor,id,'yes');await setOwnAvailability(env,actor,id,'no');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_responses').get()?.['count'],1);
    assert.equal((await availabilityRoster(env,event))[0].response,'no');
    await cacheOccurrence(env,futureEvent({start:{dateTime:new Date(Date.now()+172800000).toISOString()},end:{dateTime:new Date(Date.now()+176400000).toISOString()}}),'rescheduled');
    assert.equal(row(db)['id'],id);assert.equal((await availabilityRoster(env,row(db)))[0].response,'no');
    await setOwnAvailability(env,actor,id,null);assert.equal((await availabilityRoster(env,row(db)))[0].response,null);
    await assert.rejects(setOwnAvailability(env,{...actor,permissions:['portal.access','calendar.read']},id,'yes'),/do not allow/);
    const target=request(id+'/rsvp','PUT',{response:'yes',discordId:'another-user'});
    await assert.rejects(handleEventRoutes(target,env,`/events/${id}/rsvp`,actor),/own response/);
    await db.prepare('UPDATE event_metadata SET rsvp_closed=1').run();
    await assert.rejects(setOwnAvailability(env,actor,id,'yes'),/closed/);
  }finally{db.sqlite.close();}
});

test('calendar authorization is enforced at the HTTP boundary while active-member business logic remains reusable',async()=>{
  const {db,env}=setup();
  try{
    seedMember(db);await cacheOccurrence(env,futureEvent(),'seed');const id=String(row(db)['id']);
    const activeOnly={...actor,permissions:['member.active']} as Actor;
    await setOwnAvailability(env,activeOnly,id,'yes');
    await assert.rejects(handleEventRoutes(new Request('https://lunar.example/api/v1/events'),env,'/events',activeOnly),/do not allow/);
    await assert.rejects(handleEventRoutes(request('','POST',{}),env,'/events',actor),/do not allow/);
    await assert.rejects(handleEventRoutes(new Request('https://lunar.example/api/v1/events'),env,'/events',null),/Sign in/);
    await db.prepare("UPDATE event_occurrences SET status='canceled'").run();
    await assert.rejects(setOwnAvailability(env,actor,id,'no'),/closed/);
  }finally{db.sqlite.close();}
});

test('an RSVP racing cancellation or closure cannot insert a late answer or withdraw a preserved answer',async()=>{
  const {db,env}=setup();
  try{
    await cacheOccurrence(env,futureEvent(),'seed');const id=String(row(db)['id']);
    const batch=db.batch;
    db.batch=async statements=>{db.sqlite.prepare("UPDATE event_occurrences SET status='canceled' WHERE id=?").run(id);return batch(statements);};
    await assert.rejects(setOwnAvailability(env,actor,id,'yes'),/just closed/);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_responses').get()?.['count'],0);
    db.sqlite.prepare("UPDATE event_occurrences SET status='confirmed' WHERE id=?").run(id);
    db.sqlite.prepare('INSERT INTO event_responses(event_id,discord_id,response,updated_at) VALUES(?,?,?,?)').run(id,actor.discordId,'yes',new Date().toISOString());
    db.batch=async statements=>{db.sqlite.prepare('UPDATE event_metadata SET rsvp_closed=1').run();return batch(statements);};
    await assert.rejects(setOwnAvailability(env,actor,id,null),/just closed/);
    assert.equal(db.sqlite.prepare('SELECT response FROM event_responses WHERE event_id=?').get(id)?.['response'],'yes');
  }finally{db.sqlite.close();}
});

test('historical rosters freeze the names and responses known when an event started, excluding later active members',async()=>{
  const {db,env}=setup();
  try{
    const start=new Date(Date.now()-3600000).toISOString();const before=new Date(Date.parse(start)-300000).toISOString();
    await cacheOccurrence(env,futureEvent({start:{dateTime:start},end:{dateTime:new Date(Date.now()-1800000).toISOString()}}),'past');
    const id=String(row(db)['id']);
    db.sqlite.prepare('INSERT INTO active_member_history(discord_id,display_name,valid_from,valid_until) VALUES(?,?,?,?)').run(actor.discordId,'Historical name',before,new Date(Date.now()-1800000).toISOString());
    db.sqlite.prepare('INSERT INTO active_member_history(discord_id,display_name,valid_from) VALUES(?,?,?)').run('new-member','New member',new Date().toISOString());
    db.sqlite.prepare('INSERT INTO discord_sync_observations(observed_at) VALUES(?)').run(before);
    db.sqlite.prepare('INSERT INTO event_responses(event_id,discord_id,response,updated_at) VALUES(?,?,?,?)').run(id,actor.discordId,'yes',before);
    await freezeRosters(env);
    assert.deepEqual(await availabilityRoster(env,row(db)),[{discordId:actor.discordId,displayName:'Historical name',response:'yes'}]);
    assert.equal(row(db)['snapshot_issue'],null);
    assert.equal(memberProjection(row(db)).frozen,true);
    await freezeRosters(env);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_rosters').get()?.['count'],1);
  }finally{db.sqlite.close();}
});

test('RSVP deadlines and canceled events close availability without deleting prior responses',()=>{
  const base={status:'tentative' as const,rsvpEnabled:true,rsvpClosed:false,rsvpDeadline:'',start:'2027-01-01T18:00'};
  assert.equal(rsvpIsOpen(base,Date.parse('2027-01-01T22:59:59Z')),true);
  assert.equal(rsvpIsOpen(base,Date.parse('2027-01-01T23:00:00Z')),false);
  assert.equal(rsvpIsOpen({...base,status:'canceled'},0),false);
  assert.equal(rsvpIsOpen({...base,rsvpDeadline:'2027-01-01T12:00'},Date.parse('2027-01-01T18:00:00Z')),false);
});

test('permanent deletion after external Google deletion cascades responses and rosters and leaves only a tombstone',async()=>{
  const {db,env}=setup();const originalFetch=globalThis.fetch;
  try{
    await cacheOccurrence(env,futureEvent(),'seed');const id=String(row(db)['id']);
    db.sqlite.prepare('INSERT INTO event_responses(event_id,discord_id,response,updated_at) VALUES(?,?,?,?)').run(id,actor.discordId,'yes',new Date().toISOString());
    db.sqlite.prepare('INSERT INTO event_rosters(event_id,discord_id,display_name,response) VALUES(?,?,?,?)').run(id,actor.discordId,'Historical member','yes');
    const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
    const key=await crypto.subtle.exportKey('pkcs8',pair.privateKey);
    env.GOOGLE_PRIVATE_KEY=`-----BEGIN PRIVATE KEY-----\n${Buffer.from(key).toString('base64')}\n-----END PRIVATE KEY-----`;
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL='delete-test@example.iam.gserviceaccount.com';env.GOOGLE_CALENDAR_ID='private-calendar';
    globalThis.fetch=async input=>String(input).includes('oauth2.googleapis.com')?new Response(JSON.stringify({access_token:'test',expires_in:3600})):new Response('{}',{status:404});
    const response=await handleEventRoutes(request(id,'DELETE',{scope:'occurrence',confirm:'DELETE'}),env,`/events/${id}`,{...actor,permissions:[...actor.permissions,'event.delete']});
    assert.equal(response?.status,200);
    for(const table of ['event_occurrences','event_responses','event_rosters','event_metadata'])assert.equal(db.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.['count'],0);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_tombstones').get()?.['count'],1);
    await cacheOccurrence(env,futureEvent(),'late-sync');assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM event_occurrences').get()?.['count'],0);
  }finally{globalThis.fetch=originalFetch;db.sqlite.close();}
});
