import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import { applyInplaceRewind, applyRewind, captureRewindAgentLifecycle } from "../lib/rewind.js";

const sourceId = "session-original";
const childId = "session-fork";
const event = (seq, type, data = {}) => ({ seq, type, data });
const events = [
  event(0, "session/start"),
  event(1, "turn/start", { turn: 1 }),
  event(2, "user/message", { source: { kind: "user" }, content: "Hello from the fixture" }),
  event(3, "step/start", { turn: 1, step: 1 }),
  event(4, "step/end", { turn: 1, step: 1 }),
  event(5, "step/start", { turn: 1, step: 2 }),
  event(6, "step/end", { turn: 1, step: 2 }),
  event(7, "turn/end", { turn: 1 })
];

function fixture(rows = events, headerId = sourceId, options = {}) {
  const calls = [];
  const controller = {
    inspect: async () => ({ meta: { id: headerId }, events: rows }),
    fork: async request => { calls.push(request); await options.wait; return { sessionId: childId }; },
    cancel: () => assert.fail("rewind attempted to cancel original session"),
  };
  return { calls, ctx: { get(name) {
    if (name === "sessionController") return controller;
    if (name === "workspaceRegistry") assert.fail("rewind attempted to change original workspace");
    return undefined;
  } } };
}

test("host fork receives exact step and turn boundaries; original events survive", async () => {
  const { calls, ctx } = fixture();
  const before = JSON.stringify(events);
  const step = await applyRewind(ctx, sourceId, "once");
  const round = await applyRewind(ctx, sourceId, "round");
  assert.equal(step.ok, true);
  assert.equal(round.ok, true);
  assert.deepEqual(calls, [4, 0].map(atSeq => ({ sessionId: sourceId, atSeq, allowMigration: false })));
  assert.equal(round.text, "Hello from the fixture");
  assert.equal(JSON.stringify(events), before);
});

test("uncertain session, active replies and ambiguous event indices do not fork", async () => {
  for (const [sid, mode, fixtureArgs] of [
    ["", "round", []],
    [sourceId, "?", []],
    [sourceId, "round", [events, "session-other"]],
    [sourceId, "round", [events.slice(0, -1)]],
    [sourceId, "once", [events.filter(row => row.seq !== 2)]],
  ]) {
    const { calls, ctx } = fixture(...fixtureArgs);
    assert.equal((await applyRewind(ctx, sid, mode)).ok, false);
    assert.deepEqual(calls, []);
  }
});

test("a second click cannot create another fork while the first is pending", async () => {
  let finish;
  const { calls, ctx } = fixture(events, sourceId, { wait: new Promise(r => { finish = r; }) });
  const first = applyRewind(ctx, sourceId, "round");
  const second = await applyRewind(ctx, sourceId, "round");
  assert.equal(second.ok, false);
  finish();
  assert.equal((await first).ok, true);
  assert.equal(calls.length, 1);
});

test("in-place rewind replaces only the last round and restores the original bytes if verification fails", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-rewind-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "fixture.jsonl");
  const rows = [...events,
    event(8, "agent/inbox/spliced", { inserted: [{ id: "question-2" }] }),
    event(9, "turn/start", { turn: 2 }),
    event(10, "user/message", { id: "question-2", source: { kind: "user" }, content: "Second question" }),
    event(11, "assistant/message", { content: "Second answer" }),
    event(12, "turn/end", { turn: 2 }),
  ];
  const original = JSON.stringify(rows);
  fs.writeFileSync(target, original);
  let locked = false;
  let rejectNewLog = true;
  const storage = {
    name: "session-persistence-jsonl", root,
    resolveCurrentLog: async () => target,
    encodeMaterialization: async (_meta, _inherited, prefix) => JSON.stringify(prefix),
    open: async () => {
      assert.equal(locked, false);
      locked = true;
      return { close: async () => { locked = false; } };
    },
    readStoredLog: async () => {
      assert.equal(locked, true);
      const contents = fs.readFileSync(target, "utf8");
      if (rejectNewLog && contents !== original) throw Error("verification refused");
      return { meta: { id: sourceId }, inheritedEventCount: 0, events: JSON.parse(contents) };
    },
  };
  const catalogEvents = [];
  const lifecycleEvents = [];
  const eventService = {
    dispatch(type, args) {
      if (type === "emit" && args[0] === "api-session/removed") catalogEvents.push(args[1]);
      return [];
    },
  };
  const services = { sessionPersistence: storage, sessions: new Map(), agents: new Map() };
  const ctx = { get: key => services[key], events: eventService };
  const loop = {
    prepare(_owner, id) {
      const live = {
        header: { id },
        snapshotEvents: () => JSON.parse(fs.readFileSync(target, "utf8")),
      };
      const agent = {
        session: live, phase: { kind: "idle" },
        inbox: { current: () => ({ "next-turn": [], "next-step": [] }) },
      };
      services.agents.set(id, agent);
      services.sessions.set(id, live);
      return {
        agent, async dispose() {
          services.agents.delete(id);
          services.sessions.delete(id);
          lifecycleEvents.push("dispose");
          eventService.dispatch("emit", ["api-session/removed", id]);
          eventService.dispatch("emit", ["api-session/removed", childId]);
        },
      };
    },
  };
  t.after(captureRewindAgentLifecycle(loop));
  loop.prepare(null, sourceId);
  services.sessionController = {
    async resolveAgent(id) {
      assert.equal(locked, false);
      lifecycleEvents.push("rebind");
      return loop.prepare(null, id);
    },
  };
  assert.match((await applyInplaceRewind(ctx, sourceId)).error, /verification refused/);
  assert.equal(fs.readFileSync(target, "utf8"), original);
  assert.equal(locked, false);
  rejectNewLog = false;
  const result = await applyInplaceRewind(ctx, sourceId);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.sessionId, sourceId);
  assert.equal(result.text, "Second question");
  assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), events);
  assert.equal(locked, false);
  assert.deepEqual(lifecycleEvents, ["dispose", "rebind", "dispose", "rebind"]);
  assert.deepEqual(catalogEvents, [childId, childId]);
  eventService.dispatch("emit", ["api-session/removed", sourceId]);
  assert.deepEqual(catalogEvents, [childId, childId, sourceId]);
});

test("published frontend refreshes the same session and guards the current draft", async () => {
  const src = fs.readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const marker = "module.exports = { name:";
  const fixtureCode = `
    globalThis.api = { __dxkRewind, dxkCompleteRewind, RewindButton };
    globalThis.setHost = (workspace, sessions, conversation) => {
      __dxkWorkspace = workspace;
      __dxkHostSessions = sessions;
      __dxkConversation = conversation;
    };
  `;
  let descriptor;
  const sent = [];
  const drafts = [];
  let selected = sourceId;
  let refreshCount = 0;
  let switchOnCall = false;
  let draft = "";
  let buttonState;
  let nextRef = 0;
  let targetSession = sourceId;
  const refs = [
    { current: { closest: () => ({ getAttribute: () => targetSession }) } },
    { current: null },
    { current: false },
  ];
  const react = {
    useState: initial => {
      buttonState ??= initial;
      return [buttonState, update => { buttonState = update(buttonState); }];
    },
    useRef: () => refs[nextRef++],
    useEffect() {},
    createElement: (type, props, children) => ({ type, props, children }),
  };
  const observedSelections = [];
  let failResync = false;
  let withoutBaseline = false;
  let previousSelection;
  const projections = {
    selection: "before rewind",
    clear() {
      this.selection = undefined;
      queueMicrotask(() => observedSelections.push(this.selection));
    },
  };
  const prototype = {
    installWindow(_entries, _hasMore, baseline) {
      if (baseline) projections.selection = baseline.values.modelSelection;
    },
    async resync() {
      assert.strictEqual(manager.projectionStores.get(sourceId), projections);
      assert.equal(manager.projectionInflight.has(sourceId), false);
      assert.equal(manager.projectionLoads.has(sourceId), false);
      await Promise.resolve();
      assert.equal(projections.selection, previousSelection);
      if (failResync) {
        this.openState = "error";
        return;
      }
      this.openState = "open";
      const value = "rewound model " + (++refreshCount);
      this.installWindow([], false, { asOfSeq: 2, values: withoutBaseline ? {} : { modelSelection: value } });
    },
  };
  const model = Object.assign(Object.create(prototype), {
    projections, removed: false, openState: "open",
  });
  const manager = {
    sessions: new Map([[sourceId, model]]),
    projectionStores: new Map([[sourceId, projections]]),
    projectionInflight: new Map(),
    projectionLoads: new Map(),
  };
  const stale = [];
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { descriptor = value; } } },
    fetch: async (url, opts) => {
      if (url.includes("/diag?")) assert.fail("opening the menu read the entire session");
      sent.push(JSON.parse(opts.body));
      if (switchOnCall) selected = "session-other";
      const request = new AbortController();
      stale.push(request);
      manager.projectionLoads.set(sourceId, { state: "ready" });
      manager.projectionInflight.set(sourceId, { controller: request });
      manager.listInflight = Promise.resolve().then(() => {
        // A catalog response begun before the rewind can contain a newer cursor.
        previousSelection = projections.selection = "stale model";
        manager.projectionStores.set(sourceId, {});
      });
      model.removed = true;
      return { ok: true, json: async () => ({
        ok: true, sessionId: sourceId, mode: "inplace", text: "Hello", refresh: true,
      }) };
    },
    setTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(src.replace(marker, fixtureCode + marker), sandbox);
  descriptor.factory(() => react);
  sandbox.setHost({
    selection: { getSnapshot: () => ({ sessionId: selected }) },
    openSession: () => assert.fail("rewind navigated away"),
  }, { manager }, {
    input: { shell: id => ({
      snapshot: { draft },
      setDraft: text => { drafts.push([id, text]); },
    }) },
  });
  assert.equal((await sandbox.api.__dxkRewind("")).ok, false);
  assert.deepEqual(sent, []);
  const first = sandbox.api.dxkCompleteRewind(sourceId);
  assert.strictEqual(sandbox.api.dxkCompleteRewind(sourceId), first);
  assert.match(await first, /当前对话回退上一轮/);
  assert.equal(projections.selection, "rewound model 1");
  assert.equal(model.removed, false);
  assert.equal(selected, sourceId);
  assert.deepEqual(sent, [{ sessionId: sourceId, mode: "inplace-round" }]);
  assert.deepEqual(drafts, [[sourceId, "Hello"]]);
  draft = "Unsent draft";
  await sandbox.api.dxkCompleteRewind(sourceId);
  assert.equal(projections.selection, "rewound model 2");
  assert.equal(model.removed, false);
  assert.ok(stale.every(request => request.signal.aborted));
  assert.deepEqual(observedSelections, ["rewound model 1", "rewound model 2"]);
  assert.equal(Object.hasOwn(model, "installWindow"), false);
  switchOnCall = true;
  await sandbox.api.dxkCompleteRewind(sourceId);
  assert.equal(selected, "session-other");
  assert.equal(refreshCount, 3);
  assert.deepEqual(drafts, [[sourceId, "Hello"]]);

  selected = sourceId;
  switchOnCall = false;
  withoutBaseline = true;
  await sandbox.api.dxkCompleteRewind(sourceId);
  assert.equal(projections.selection, "stale model");
  assert.equal(observedSelections.length, 3);
  withoutBaseline = false;
  failResync = true;
  assert.match(await sandbox.api.dxkCompleteRewind(sourceId), /回退已保存/);
  assert.equal(projections.selection, "stale model");
  assert.equal(Object.hasOwn(model, "installWindow"), false);
  failResync = false;
  model.openState = "open";
  model.removed = false;
  const sentBeforeMenu = sent.length;

  // Exercise the actual toolbar callbacks, including a menu left open during a session switch.
  selected = sourceId;
  switchOnCall = false;
  function toolbar() {
    nextRef = 0;
    return sandbox.api.RewindButton({}).children;
  }
  const click = { preventDefault() {} };
  toolbar()[0].props.onClick(click);
  let choices = toolbar()[1].children.filter(node => node?.type === "button");
  assert.equal(choices.length, 1);
  choices[0].props.onClick(click);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, sentBeforeMenu + 1);
  assert.deepEqual(sent.at(-1), { sessionId: sourceId, mode: "inplace-round" });
  const requestCount = sent.length;
  toolbar()[0].props.onClick(click);
  choices = toolbar()[1].children.filter(node => node?.type === "button");
  targetSession = childId;
  choices[0].props.onClick(click);
  assert.equal(sent.length, requestCount);
});

test("rewind with a primed write handle still verifies the rewritten file and rejects external changes", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-cache-"));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const target = path.join(root,"history.jsonl");
  fs.writeFileSync(target, JSON.stringify(events));
  let reads = 0, concurrent = true;
  const meta = { id:sourceId };
  const storage = {
    name:"session-persistence-jsonl", root,
    resolveCurrentLog:async()=>target,
    open:async()=>({
      id:sourceId, header:meta, access:"write", storage, lease:{},
      state:{materialized:true, cursor:events.length, inheritedEventCount:0,
        primed:{meta,events,inheritedEventCount:0}},
      close:async()=>{}
    }),
    encodeMaterialization:async(_m,_i,rows)=>{
      if(concurrent) fs.appendFileSync(target," ");
      return JSON.stringify(rows);
    },
    readStoredLog:async()=>{
      reads++;
      return {meta,events:JSON.parse(fs.readFileSync(target,"utf8")),inheritedEventCount:0};
    },
  };
  const ctx = {get:k=>({sessionPersistence:storage,sessions:new Map(),agents:new Map()})[k]};
  const failed=await applyInplaceRewind(ctx,sourceId);
  assert.match(failed.error,/已变更/);
  assert.equal(fs.readFileSync(target,"utf8"),JSON.stringify(events)+" ");
  concurrent=false;
  const done=await applyInplaceRewind(ctx,sourceId);
  assert.equal(done.ok,true,done.error);
  assert.equal(reads,1,"only the write verification needs a second decode");
  assert.ok(JSON.parse(fs.readFileSync(target,"utf8")).length < events.length);
});

test("a pending sidebar, missing model and retryable history error do not trigger a second write",async()=>{
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  const id=sourceId;
  let descriptor, writes=0, reads=0, choice={next:"kept"};
  const model={
    openState:"open",
    projections:{values:()=>({modelSelection:choice}),clear(){choice=undefined;}},
    installWindow(a,b,baseline){choice=baseline.values.modelSelection},
    async resync(){
      reads++;
      if(reads===1) this.installWindow([],false,{values:{inbox:{}}});
      else this.openState="error";
    },
    async open(){this.openState="open";},
  };
  const sessions={manager:{sessions:new Map([[id,model]]),listInflight:new Promise(()=>{})}};
  const sandbox={window:{__ModuleLoader__:{load:d=>{descriptor=d;}}},setTimeout,clearTimeout,sessions,
    fetch:async()=>{writes++;return {ok:true,json:async()=>({ok:true,mode:"inplace",refresh:true,sessionId:id})}}};
  const marker="module.exports = { name:";
  vm.runInNewContext(code.replace(marker,'__dxkHostSessions=globalThis.sessions; __dxkWorkspace={selection:{getSnapshot:()=>({sessionId:"session-original"})}}; globalThis.undo=dxkCompleteRewind; '+marker),sandbox);
  descriptor.factory(()=>({}));
  assert.match(await sandbox.undo(id),/当前对话回退/);
  assert.equal(choice.next,"kept");
  assert.match(await sandbox.undo(id),/当前对话回退/);
  assert.equal(model.openState,"open");
  assert.equal(writes,2);
  model.running=true;
  assert.match(await sandbox.undo(id),/回复尚未结束/);
  assert.equal(writes,2);
});

test("sidebar delete uses the host menu primitive and keeps confirmation separate",()=>{
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  let descriptor,confirmId,closed=false;
  const hostButton=function MenuItemButton(){};
  const react={useState:v=>[v,()=>{}],createElement:(type,props,children)=>({type,props,children})};
  const sandbox={window:{__ModuleLoader__:{load:value=>{descriptor=value}}},confirm:id=>{confirmId=id}};
  vm.runInNewContext(code.replace("module.exports = { name:", "dxkConfirmDeleteDialog=globalThis.confirm; globalThis.item=DeleteSessionMenuItem; module.exports = { name:"),sandbox);
  descriptor.factory(n=>n==="react"?react:{MenuItemButton:hostButton});
  const item=sandbox.item({sessionId:sourceId,useMenuOpenState:()=>[true,v=>{closed=!v}]});
  assert.equal(item.type,hostButton);
  assert.ok(item.props.icon);
  assert.equal(item.props.danger,true);
  assert.equal(confirmId,undefined);
  item.props.onSelect({});
  assert.ok(closed);
  assert.equal(confirmId,sourceId);
});

test("composer recovery is limited to a stalled, visible, idle main session and stops on dispose",async()=>{
  let descriptor,tick,now=0,reads=0,stopped=false;
  const model={openState:"loading",async resync(){reads++;this.openState="open"}};
  const editor={contains:node=>node===editor,matches:()=>false};
  const seat={querySelector:s=>s==="[data-composer-input]"?editor:
    s.split(",").includes("[data-composer-overlay]")?{}:null};
  const panel={dataset:{contentPhase:"settling"},getClientRects:()=>[{}],closest:()=>null,querySelector:()=>seat};
  const sandbox={
    window:{__ModuleLoader__:{load:v=>{descriptor=v}},setInterval:cb=>{tick=cb;return 42},clearInterval:n=>{stopped=n===42}},
    document:{body:{},querySelector:()=>panel,addEventListener(){},removeEventListener(){}},
    Date:{now:()=>now},CSS:{escape:x=>x},setTimeout,clearTimeout,
    sessions:{manager:{sessions:new Map([[sourceId,model]])}},
  };
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  vm.runInNewContext(code.replace("module.exports = { name:",'__dxkHostSessions=globalThis.sessions; __dxkWorkspace={selection:{getSnapshot:()=>({sessionId:"session-original"})}};globalThis.watch=watchComposer;module.exports = { name:'),sandbox);
  descriptor.factory(()=>({}));
  const stop=sandbox.watch({on(){}});
  sandbox.document.activeElement=editor;
  tick();now+=20000;tick();await new Promise(r=>setImmediate(r));
  assert.equal(reads,0,"never interrupt an active draft");
  sandbox.document.activeElement=null;
  for(const state of ["running","removed","subagent"]){
    model[state]=true;tick();now+=20000;tick();delete model[state];
  }
  assert.equal(reads,0);
  tick();now+=8000;tick();assert.equal(reads,0);
  now+=4000;tick();await new Promise(r=>setImmediate(r));
  assert.equal(reads,1);
  stop();assert.ok(stopped);
});


test("retired host input switches to an independent composer once during generation, preserving the model and pending draft", async()=>{
  let descriptor,tick,listener,unsubscribed=false,reads=0;
  const model={running:true,openState:"open",resync(){reads++}};
  const draft={text:"keep typing"};
  const key="conversation.composer.bar";
  const native={component:()=>null,options:{priority:0},locale:"ui",
    children:{"conversation.input.model":{},"conversation.input.left":{}},inject:()=>({draft})};
  const entries=[native], failed=new Set();
  const slots={
    entries:name=>name===key?entries:[],
    entriesOfSlot:name=>slots.entries(name).filter(e=>!failed.has(e)).slice(0,1),
    subscribe(name,cb){assert.equal(name,key);listener=cb;return ()=>{unsubscribed=true;};},
    register(options,component){
      assert.equal(options.name,key);assert.equal(options.priority,1);
      assert.equal(options.children,undefined);
      const entry={...options,component};
      entries.push(entry);
      return ()=>{const i=entries.indexOf(entry);if(i!==-1)entries.splice(i,1);};
    }
  };
  const sandbox={
    window:{__ModuleLoader__:{load:v=>{descriptor=v}},setInterval:cb=>{tick=cb;return 1},clearInterval(){}},
    document:{body:{},querySelector:()=>null,addEventListener(){},removeEventListener(){}},
    CSS:{escape:x=>x},sessions:{manager:{sessions:new Map([[sourceId,model]])}}
  };
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  vm.runInNewContext(code.replace("module.exports = { name:",'__dxkHostSessions=globalThis.sessions; __dxkWorkspace={selection:{getSnapshot:()=>({sessionId:"session-original"})}};globalThis.watch=watchComposer;module.exports = { name:'),sandbox);
  descriptor.factory(()=>({}));
  const stop=sandbox.watch({slots,on(){}});
  listener();assert.equal(entries.length,1);
  failed.add(native);listener();tick();
  const fallback=slots.entriesOfSlot(key)[0];
  assert.notEqual(fallback.component,native.component);
  assert.equal(fallback.component.name,"DxkCompactComposer");
  assert.equal(fallback.inject().draft,draft);
  failed.add(fallback);listener();listener();tick();
  assert.equal(entries.length,2,"no repeated auto-mount");
  assert.equal(reads,0);
  stop();assert.equal(entries.length,1);assert.ok(unsubscribed);
});

test("compact fallback uses the current draft, handles IME, and never invokes unowned child slots",()=>{
  let descriptor, sent=[], wrote=[], active=sourceId;
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  const sandbox={window:{__ModuleLoader__:{load:v=>{descriptor=v}}},setTimeout(){},selection:()=>({sessionId:active})};
  vm.runInNewContext(code.replace("module.exports = { name:",'__dxkWorkspace={selection:{getSnapshot:globalThis.selection}};globalThis.fallback=DxkCompactComposer;module.exports = { name:'),sandbox);
  const react={createElement:(type,props,...children)=>({type,props,children}),useState:value=>[value,()=>{}],useRef:current=>({current})};
  descriptor.factory(()=>react);
  let input={phase:"plain",draft:"original",draftRev:1,attachmentIds:[]};
  const props={
    sessionId:sourceId,useInput:f=>f(input),useSession:f=>f({running:true}),useBusyEnter:f=>f("steer"),
    inputActions:{setDraft:text=>wrote.push(text)},keyboard:{get snapshot(){return input},submit:(mode,source)=>sent.push([mode,source])},
    renderSlot:()=>assert.fail("child slot belongs to original entry")
  };
  function field(extra) {
    const element=sandbox.fallback({...props,...extra});
    const card=element.type(element.props).children[0];
    return card.children.find(item=>item?.type==="textarea").props;
  }
  const editor=field();
  assert.equal(editor.value,"original");
  assert.deepEqual(wrote,[]);
  editor.onChange({target:{value:"edit"}});
  assert.deepEqual(wrote,["edit"]);
  const key={key:"Enter",preventDefault(){},stopPropagation(){}};
  editor.onCompositionStart();editor.onKeyDown(key);editor.onCompositionEnd();
  editor.onKeyDown({...key,nativeEvent:{isComposing:true}});
  editor.onKeyDown({...key,shiftKey:true});
  editor.onKeyDown({...key,repeat:true});
  field({blocked:{reason:"wait"}}).onKeyDown(key);
  field({useSession:f=>f({removed:true})}).onKeyDown(key);
  field({useSession:f=>f({subagent:{address:{mode:"readonly"}}})}).onKeyDown(key);
  assert.deepEqual(sent,[]);
  editor.onKeyDown(key);editor.onKeyDown(key);
  assert.deepEqual(sent,[["steer","enter"]]);
  const previous=field();
  input={...input,draftRev:2,draft:"new"};
  previous.onKeyDown(key);
  active="elsewhere";
  field().onKeyDown(key);field().onChange({target:{value:"wrong"}});
  active=sourceId;
  input={...input,attachmentIds:["uploading"]};field().onKeyDown(key);
  input={...input,attachmentIds:[],phase:"submitting"};field().onKeyDown(key);
  assert.equal(sent.length,1);
  assert.deepEqual(wrote,["edit"]);
});

test("offscreen composer returns in place during a running turn and yields to overlays",()=>{
  let descriptor,clock=1000,repair=false,overlay=false,visible=false,healthy=0;
  class Observer {observe(){} disconnect(){}}
  const card={closest:()=>null,querySelector:()=>({}),checkVisibility:()=>true,
    getBoundingClientRect:()=>({left:20,right:690,top:visible?410:-6000,bottom:visible?540:-5870})};
  const seat={querySelector:s=>s==="[data-composer-card]"?card:null};
  const scroll={
    querySelector:s=>s.includes("data-composer-seat")?seat:overlay?{}:null,
    getBoundingClientRect:()=>({width:700,height:550,left:0,right:700,top:0,bottom:550}),
    hasAttribute:()=>repair,removeAttribute:()=>{repair=false;},setAttribute:()=>{repair=true;}
  };
  const panel={dataset:{conversationSession:sourceId},closest:()=>null,getClientRects:()=>[{}],querySelector:()=>scroll};
  const sandbox={
    window:{__ModuleLoader__:{load:v=>{descriptor=v}},IntersectionObserver:Observer,MutationObserver:Observer,
      addEventListener(){},removeEventListener(){}},
    document:{querySelectorAll:()=>[panel],addEventListener(){},removeEventListener(){}},
    Date:{now:()=>clock},setTimeout:()=>42,clearTimeout(){}
  };
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  vm.runInNewContext(code.replace("module.exports = { name:",'globalThis.observe=watchInputViewport;module.exports = { name:'),sandbox);
  descriptor.factory(()=>({}));
  const observer=sandbox.observe({healthy(){healthy++;}});
  observer.check();assert.equal(repair,false,"ignore transient layout");
  clock+=150;observer.check();assert.equal(repair,true);
  visible=true;observer.check();assert.equal(healthy,1);
  overlay=true;observer.check();assert.equal(repair,false);
  overlay=false;visible=false;observer.check();clock+=150;observer.check();assert.equal(repair,true);
  observer.dispose();assert.equal(repair,false);
});

test("input retry reports a failed mount and requires confirmation before reloading the page",async()=>{
  let descriptor,tick,refreshes=0,tries=0,id=sourceId;
  const node=()=>({
    isConnected:true,children:[],setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},
    addEventListener(k,fn){this[k]=fn;},appendChild(child){this.children.push(child);},
    remove(){this.removed=true;},focus(){}
  });
  const seat={querySelector:q=>q.includes("data-slot-error")?{}:null};
  const panel=Object.assign(node(),{
    dataset:{contentPhase:"active"},isConnected:true,getClientRects:()=>[{}],
    querySelector:q=>q==="[data-composer-seat]"?seat:null,closest:()=>null
  });
  const model={running:true,resync(){assert.fail("never refresh a running session")}};
  const sandbox={
    window:{__ModuleLoader__:{load:v=>{descriptor=v}},setInterval:cb=>{tick=cb;return 1},clearInterval(){},
      location:{reload(){refreshes++;}}},
    document:{body:node(),createElement:node,querySelector:()=>panel,addEventListener(){},removeEventListener(){}},
    CSS:{escape:x=>x},setTimeout:cb=>setImmediate(cb),clearTimeout:clearImmediate,
    sessions:{manager:{sessions:new Map([[sourceId,model]])}},
    select:()=>({sessionId:id}),retry:()=>{tries++;return false}
  };
  const code=fs.readFileSync(new URL("../client.js",import.meta.url),"utf8");
  vm.runInNewContext(code.replace("module.exports = { name:",'__dxkHostSessions=globalThis.sessions; __dxkWorkspace={selection:{getSnapshot:globalThis.select}};watchInputRenderer=()=>({retry:globalThis.retry,dispose(){}});globalThis.watch=watchComposer;module.exports = { name:'),sandbox);
  descriptor.factory(()=>({}));
  const stop=sandbox.watch({on(){}});
  tick();tick();
  assert.equal(panel.children.length,1);
  const row=panel.children[0];
  const [status,button,reload,cancel,confirm]=row.children;
  const initial=status.textContent;
  button.click();button.click();
  assert.equal(tries,1);assert.equal(button.disabled,true);assert.equal(reload.hidden,true);
  for(let n=0;n<6;n++)await new Promise(r=>setImmediate(r));
  assert.equal(button.disabled,false);
  assert.notEqual(status.textContent,initial);
  assert.equal(reload.hidden,false);
  reload.click();assert.equal(refreshes,0);assert.equal(confirm.hidden,false);
  cancel.click();assert.equal(confirm.hidden,true);assert.equal(refreshes,0);
  reload.click();id="another";confirm.click();
  assert.equal(refreshes,0);assert.ok(row.removed);
  stop();
});
