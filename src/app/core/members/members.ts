import { isPlatformBrowser } from '@angular/common';
import { Component, ElementRef, OnDestroy, OnInit, PLATFORM_ID, ViewChild, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { LocationInputComponent } from '../../shared/location-input/location-input';
import { EVENT_TIME_ZONE, louisvilleInstant, type Availability, type EventInput, type EventScope, type MemberEvent, type Recurrence, type RosterMember } from '../../../../shared/events';
import { availabilityEvents, availabilityRange, eventDay, louisvilleDay, matchesMemberFilters, shiftDay, type MemberEventFilters } from './member-dates';

interface User { discordId:string; displayName:string; permissions:string[]; isAdmin:boolean; }
interface Role { id:string; name:string; color:number; protected:boolean; permissions:string[]; }
interface Member { discordId:string; displayName:string; username:string; bot:boolean; present:boolean; roles:string[]; permissions:string[]; isAdmin:boolean; }
interface IntegrationHealth { discord:{lastSuccess:string|null;lastError:string|null}; calendar:{lastSuccess:string|null;lastError:string|null;issue?:string|null}; configured:Record<string,boolean>; }
type View = 'dashboard'|'calendar'|'rsvps'|'permissions'|'roster'|'integrations';

@Component({
  selector: 'app-members', standalone: true,
  imports: [FormsModule, LocationInputComponent],
  templateUrl: './members.html', styleUrl: './members.scss',
})
export class MembersComponent implements OnInit, OnDestroy {
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  user:User|null = null;
  loading = true;
  busy = false;
  error = '';
  message = '';
  authConfigured = true;
  view:View = 'dashboard';
  events:MemberEvent[] = [];
  calendarEvents:MemberEvent[] = [];
  selected:MemberEvent|null = null;
  roster:RosterMember[] = [];
  rosterFilter = 'all';
  availabilityFilters:MemberEventFilters = {type:'all',status:'all',response:'all'};
  calendarFilters:MemberEventFilters = {type:'all',status:'all',response:'all'};
  availabilityDays:14|28 = 14;
  dashboardDays:14|28 = 14;
  includePast = false;
  calendarMode:'agenda'|'month' = 'month';
  month = new Date(`${louisvilleDay().slice(0,7)}-01T12:00:00Z`);
  editor:EventInput|null = null;
  editing:MemberEvent|null = null;
  editScope:EventScope = 'occurrence';
  submissionId = '';
  recurrenceEnd = 'never';
  monthlyMode = 'date';
  deleteScope:EventScope = 'occurrence';
  deleteConfirm = '';
  @ViewChild('deleteDialog') deleteDialog?:ElementRef<HTMLDialogElement>;
  private previousOverflow:string|null=null;
  roles:Role[] = [];
  members:Member[] = [];
  permissionOptions:string[] = [];
  roleSearch = '';
  memberSearch = '';
  health:IntegrationHealth|null = null;
  readonly weekdays = [{id:'MO',name:'Monday'},{id:'TU',name:'Tuesday'},{id:'WE',name:'Wednesday'},{id:'TH',name:'Thursday'},{id:'FR',name:'Friday'},{id:'SA',name:'Saturday'},{id:'SU',name:'Sunday'}];
  readonly permissionLabels:Record<string,string> = {'member.active':'Active team member','portal.access':'Member page access','calendar.read':'Full calendar access','event.create':'Create events','event.delete':'Cancel, restore, and permanently delete events','event.edit':'Edit events','rsvp.manage':'Manage RSVP settings'};
  get canRead():boolean { return this.can('portal.access') && this.can('calendar.read'); }
  can(permission:string):boolean { return !!this.user?.permissions.includes(permission); }
  get outstanding():MemberEvent[] { return this.outstandingFor(this.dashboardDays); }
  get moreOutstanding():boolean { return this.outstandingFor(28).length > this.outstandingFor(14).length; }
  private outstandingFor(days:14|28):MemberEvent[] {
    return this.can('member.active') ? availabilityEvents(this.events,{type:'all',status:'all',response:'unresponded'},days).filter(event=>event.rsvpOpen) : [];
  }
  get nextEvent():MemberEvent|undefined { return this.events.find(event => event.status !== 'canceled' && this.eventInstant(event) > Date.now()); }
  get visibleAvailability():MemberEvent[] { return availabilityEvents(this.events,this.availabilityFilters,this.availabilityDays,this.includePast); }
  get moreAvailability():boolean { return availabilityEvents(this.events,this.availabilityFilters,28,this.includePast).length > availabilityEvents(this.events,this.availabilityFilters,14,this.includePast).length; }
  get availabilityWindow():string {
    const range=availabilityRange(this.availabilityDays,this.includePast);
    return `${this.date(range.from,true)} – ${this.date(shiftDay(range.until,-1),true)}`;
  }
  get monthStart():string { return this.month.toISOString().slice(0,7)+'-01'; }
  get monthEnd():string { return new Date(Date.UTC(this.month.getUTCFullYear(),this.month.getUTCMonth()+1,1,12)).toISOString().slice(0,10); }
  get gridStart():string { return shiftDay(this.monthStart,-this.month.getUTCDay()); }
  get visibleCalendar():MemberEvent[] { return this.calendarEvents.filter(event=>matchesMemberFilters(event,this.calendarFilters)); }
  get agendaEvents():MemberEvent[] { return this.visibleCalendar.filter(event=>{const day=eventDay(event);return day>=this.monthStart&&day<this.monthEnd;}); }
  get filteredRoles():Role[] { return this.roles.filter(role => role.name.toLowerCase().includes(this.roleSearch.toLowerCase())); }
  get filteredMembers():Member[] { return this.members.filter(member => `${member.displayName} ${member.discordId} ${member.username}`.toLowerCase().includes(this.memberSearch.toLowerCase())); }
  get visibleRoster():RosterMember[] { return this.roster.filter(member => this.rosterFilter === 'all' || (member.response || 'unresponded') === this.rosterFilter); }
  get monthLabel():string { return this.month.toLocaleDateString('en-US', {month:'long',year:'numeric',timeZone:'UTC'}); }
  get monthCells():Array<{label:number;key:string;current:boolean;events:MemberEvent[]}> {
    const eventsByDay = new Map<string,MemberEvent[]>();
    for(const event of this.visibleCalendar){
      const key=eventDay(event);
      const day=eventsByDay.get(key)||[];
      day.push(event);eventsByDay.set(key,day);
    }
    return Array.from({length:42},(_,index) => {
      const key=shiftDay(this.gridStart,index);
      return {label:Number(key.slice(8)),key,current:key.slice(0,7)===this.monthStart.slice(0,7),events:eventsByDay.get(key)||[]};
    });
  }
  ngOnInit():void {
    if (!this.browser) { this.loading=false; return; }
    this.route.queryParamMap.subscribe(params => {
      const view = params.get('view');
      if (view && ['dashboard','calendar','rsvps','permissions','roster','integrations'].includes(view)) this.view=view as View;
    });
    void this.load();
  }
  ngOnDestroy():void{this.closeDelete();}
  async api<T>(path:string,method='GET',body?:unknown):Promise<T> {
    const response = await fetch(`/api/v1${path}`, {method,credentials:'same-origin',headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result = await response.json() as T & {error?:string};
    if (!response.ok) throw new Error(result.error || 'This request could not be completed. Try again.');
    return result;
  }
  async action(work:()=>Promise<void>):Promise<void> {
    if(this.busy)return; this.busy=true;this.error='';this.message='';
    try{await work();}catch(error){this.error=error instanceof Error?error.message:'This request could not be completed.';}finally{this.busy=false;}
  }
  async load():Promise<void> {
    this.loading=true;this.error='';
    try {
      const result=await this.api<{user:User|null;authConfigured:boolean;permissions:string[]}>('/me');
      this.user=result.user;this.authConfigured=result.authConfigured;this.permissionOptions=result.permissions;
      if(this.canRead)await this.loadEvents();
      if(this.user?.isAdmin && ['permissions','roster','integrations'].includes(this.view))await this.loadAdmin();
      const eventId=this.route.snapshot.queryParamMap.get('event');
      if(eventId&&this.canRead)await this.openEvent(eventId);
    }catch(error){this.error=error instanceof Error?error.message:'The member portal is temporarily unavailable.';}finally{this.loading=false;}
  }
  async signIn():Promise<void> {
    await this.action(async()=>{
      const response=await fetch('/api/auth/sign-in/social',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:'discord',callbackURL:`${window.location.origin}/members`})});
      const result=await response.json() as {url?:string;message?:string};
      if(!response.ok||!result.url)throw new Error(result.message||'Discord sign-in is temporarily unavailable.');
      window.location.assign(result.url);
    });
  }
  async signOut():Promise<void> {
    await this.action(async()=>{const result=await fetch('/api/auth/sign-out',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!result.ok)throw new Error('Could not sign out. Try again.');this.user=null;this.events=[];this.calendarEvents=[];this.selected=null;this.editor=null;this.roster=[];});
  }
  async changeView(view:View):Promise<void> {
    this.view=view;this.selected=null;this.editor=null;this.error='';
    void this.router.navigate([], {relativeTo:this.route,queryParams:{view,event:null},queryParamsHandling:'merge'});
    if(['permissions','roster','integrations'].includes(view))await this.action(()=>this.loadAdmin());
  }
  async loadEvents():Promise<void> {
    const today=louisvilleDay();
    const upper=new Date(`${today}T12:00:00Z`);upper.setUTCMonth(upper.getUTCMonth()+18);
    const [upcoming,calendar]=await Promise.all([
      this.api<{events:MemberEvent[]}>(`/events?from=${encodeURIComponent(louisvilleInstant(shiftDay(today,-28)))}&to=${encodeURIComponent(louisvilleInstant(upper.toISOString().slice(0,10)))}`),
      this.fetchCalendar(),
    ]);
    this.events=upcoming.events;this.calendarEvents=calendar.events;
  }
  private fetchCalendar():Promise<{events:MemberEvent[]}> {
    return this.api(`/events?from=${encodeURIComponent(louisvilleInstant(this.gridStart))}&to=${encodeURIComponent(louisvilleInstant(shiftDay(this.gridStart,42)))}`);
  }
  private async refreshSelected(id:string):Promise<void> {
    const result=await this.api<{event:MemberEvent;roster:RosterMember[]}>(`/events/${encodeURIComponent(id)}`);
    this.selected=result.event;this.roster=result.roster;
  }
  async openEvent(id:string):Promise<void> {
    await this.action(async()=>{
      await this.refreshSelected(id);this.editor=null;this.rosterFilter='all';this.editScope='occurrence';
      void this.router.navigate([], {relativeTo:this.route,queryParams:{event:id},queryParamsHandling:'merge'});
    });
  }
  closeEvent():void {this.selected=null;this.editor=null;void this.router.navigate([], {relativeTo:this.route,queryParams:{event:null},queryParamsHandling:'merge'});}
  count(response:string):number{return this.roster.filter(member=>(member.response||'unresponded')===response).length;}
  async respond(response:Availability):Promise<void>{
    if(!this.selected)return;
    const id=this.selected.id;
    await this.action(async()=>{
      await this.api(`/events/${id}/rsvp`,'PUT',{response});
      await this.refreshSelected(id);await this.loadEvents();this.message=response?'Response saved.':'Response withdrawn.';
    });
  }
  startCreate():void {
    this.editing=null;this.selected=null;this.editScope='occurrence';this.submissionId=crypto.randomUUID().replace(/-/g,'');this.recurrenceEnd='never';this.monthlyMode='date';
    this.editor={title:'',type:'practice',status:'confirmed',start:'',end:'',allDay:false,location:'',instructions:'',arrival:'',recurrence:null,visibility:'members',publicTitle:'',publicLocation:'',publicDescription:'',rsvpEnabled:true,rsvpClosed:false,rsvpDeadline:''};
  }
  editEvent():void {
    if(!this.selected)return;this.editing=this.selected;
    this.editor=this.cleanInput(this.selected);
    this.editor.recurrence=this.selected.recurrence ? {...this.selected.recurrence,weekdays:this.selected.recurrence.weekdays?.slice()} : null;
    if(this.editor.allDay)this.editor.end=shiftDay(this.editor.end,-1);
    for(const key of ['start','end','arrival','rsvpDeadline'] as const) if(this.editor[key]&&!(this.editor.allDay&&(key==='start'||key==='end'))) this.editor[key]=this.localTime(this.editor[key]);
    this.recurrenceEnd=this.editor.recurrence?.until?'date':this.editor.recurrence?.count?'count':'never';
    this.monthlyMode=this.editor.recurrence?.monthWeek?'weekday':'date';
  }
  cleanInput(event:EventInput):EventInput {
    const {title,type,status,start,end,allDay,location,instructions,arrival,recurrence,visibility,publicTitle,publicLocation,publicDescription,rsvpEnabled,rsvpClosed,rsvpDeadline}=event;
    return {title,type,status,start,end,allDay,location,instructions,arrival,recurrence,visibility,publicTitle,publicLocation,publicDescription,rsvpEnabled,rsvpClosed,rsvpDeadline};
  }
  setRecurrence(frequency:string):void {
    if(!this.editor)return;
    this.editor.recurrence=frequency?{frequency:frequency as Recurrence['frequency'],interval:1}:null;
  }
  setWeekday(day:string,checked:boolean):void {
    if(!this.editor?.recurrence)return;
    const days=this.editor.recurrence.weekdays||[];
    this.editor.recurrence.weekdays=checked?[...days.filter(value=>value!==day),day]:days.filter(value=>value!==day);
  }
  setRecurrenceEnd(value:string):void{
    this.recurrenceEnd=value;if(!this.editor?.recurrence)return;
    delete this.editor.recurrence.until;delete this.editor.recurrence.count;
    if(value==='count')this.editor.recurrence.count=10;
  }
  setMonthlyMode(value:string):void{
    this.monthlyMode=value;if(!this.editor?.recurrence)return;
    delete this.editor.recurrence.monthDay;delete this.editor.recurrence.monthWeek;delete this.editor.recurrence.weekdays;
    if(value==='weekday'){this.editor.recurrence.monthWeek=1;this.editor.recurrence.weekdays=['MO'];}
  }
  async saveEvent():Promise<void>{
    if(!this.editor)return;
    await this.action(async()=>{
      const data=this.cleanInput(this.editor!);
      if(data.allDay)data.end=shiftDay(data.end,1);
      const editedId=this.editing?.id;
      if(this.editing)await this.api(`/events/${this.editing.id}`,'PATCH',{event:data,scope:this.editScope,etag:this.editing.etag});
      else await this.api('/events','POST',{event:data,submissionId:this.submissionId});
      this.editor=null;this.editing=null;await this.loadEvents();
      if(editedId)await this.refreshSelected(editedId);
      this.message='Event saved.';
    });
  }
  async changeStatus(status:'confirmed'|'tentative'|'canceled'):Promise<void>{
    if(!this.selected)return;
    await this.action(async()=>{
      await this.api(`/events/${this.selected!.id}`,'PATCH',{event:{...this.cleanInput(this.selected!),status},scope:this.editScope,etag:this.selected!.etag});
      await this.refreshSelected(this.selected!.id);await this.loadEvents();this.message=status==='canceled'?'Event canceled.':'Event updated.';
    });
  }
  async saveRsvpSettings():Promise<void>{
    if(!this.selected)return;
    await this.action(async()=>{
      await this.api(`/events/${this.selected!.id}/settings`,'PUT',{rsvpEnabled:this.selected!.rsvpEnabled,rsvpClosed:this.selected!.rsvpClosed,rsvpDeadline:this.selected!.rsvpDeadline,scope:this.editScope});
      await this.refreshSelected(this.selected!.id);await this.loadEvents();this.message='RSVP settings saved.';
    });
  }
  async permanentlyDelete():Promise<void>{
    if(!this.selected)return;
    await this.action(async()=>{await this.api(`/events/${this.selected!.id}`,'DELETE',{scope:this.deleteScope,confirm:this.deleteConfirm});this.deleteDialog?.nativeElement.close();this.closeEvent();await this.loadEvents();this.message='Event deleted.';});
  }
  openDelete():void{this.deleteScope=this.editScope;this.deleteConfirm='';this.previousOverflow=document.body.style.overflow;document.body.style.overflow='hidden';this.deleteDialog?.nativeElement.showModal();}
  closeDelete():void{if(this.previousOverflow!==null){document.body.style.overflow=this.previousOverflow;this.previousOverflow=null;}}
  async moveMonth(direction:number):Promise<void>{
    await this.action(async()=>{
      const previous=this.month;
      this.month=new Date(Date.UTC(this.month.getUTCFullYear(),this.month.getUTCMonth()+direction,1,12));
      try{this.calendarEvents=(await this.fetchCalendar()).events;}catch(error){this.month=previous;throw error;}
    });
  }
  async today():Promise<void>{
    const current=new Date(`${louisvilleDay().slice(0,7)}-01T12:00:00Z`);
    await this.moveMonth((current.getUTCFullYear()-this.month.getUTCFullYear())*12+current.getUTCMonth()-this.month.getUTCMonth());
  }
  eventInstant(event:MemberEvent):number{return Date.parse(louisvilleInstant(event.start));}
  shortTime(event:MemberEvent):string{return new Date(event.start).toLocaleTimeString('en-US',{timeZone:EVENT_TIME_ZONE,hour:'numeric',minute:'2-digit'});}
  when(event:MemberEvent):string{
    if(!event.allDay)return this.date(event.start);
    const lastDay=shiftDay(event.end,-1);
    return `${this.date(event.start,true)}${lastDay!==event.start?' – '+this.date(lastDay,true):''} · All day`;
  }
  date(value:string,allDay=false):string{
    if(!value)return '';
    if(allDay)return new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US',{dateStyle:'full',timeZone:'UTC'});
    return new Date(value).toLocaleString('en-US',{timeZone:EVENT_TIME_ZONE,weekday:'short',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  }
  localTime(value:string):string{if(!/Z$|[+-]\d{2}:\d{2}$/.test(value))return value;return new Intl.DateTimeFormat('sv-SE',{timeZone:EVENT_TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value)).replace(' ','T');}
  async loadAdmin():Promise<void>{
    if(!this.user?.isAdmin)return;
    if(this.view==='permissions'){const result=await this.api<{roles:Role[];permissions:string[]}>('/admin/roles');this.roles=result.roles;this.permissionOptions=result.permissions;}
    if(this.view==='roster'){
      const [members,roles]=await Promise.all([this.api<{members:Member[]}>('/admin/members'),this.api<{roles:Role[]}>('/admin/roles')]);
      this.members=members.members;this.roles=roles.roles;
    }
    if(this.view==='integrations')this.health=await this.api<IntegrationHealth>('/admin/integrations');
  }
  togglePermission(role:Role,permission:string,checked:boolean):void{role.permissions=checked?[...role.permissions.filter(value=>value!==permission),permission]:role.permissions.filter(value=>value!==permission);}
  async saveRole(role:Role):Promise<void>{await this.action(async()=>{await this.api(`/admin/roles/${role.id}`,'PUT',{permissions:role.permissions});this.message='Permissions saved.';});}
  async synchronize(service:string):Promise<void>{await this.action(async()=>{await this.api('/admin/sync','POST',{service});await this.loadAdmin();if(this.canRead)await this.loadEvents();if(this.selected)await this.refreshSelected(this.selected.id);this.message='Data refreshed.';});}
  roleColor(role:Role):string{return role.color?`#${role.color.toString(16).padStart(6,'0')}`:'#641313';}
  permissionNames(permissions:string[]):string{return permissions.map(permission=>this.permissionLabels[permission]||'Other access').join(', ')||'None';}
  roleNames(ids:string[]):string{return ids.map(id=>this.roles.find(role=>role.id===id)?.name||'Unavailable role').join(', ')||'None';}
  healthEntries():Array<{name:string;ready:boolean}>{
    const names:Record<string,string>={discord:'Discord',calendar:'Google Calendar',inquiries:'Inquiry forms',turnstile:'Form protection',maps:'Location suggestions'};
    return Object.entries(this.health?.configured||{}).map(([name,ready])=>({name:names[name]||'Other integration',ready}));
  }
}
