/* GuestMint mesh-proof transport — a faithful stand-in for the
   PeerJS client, used ONLY by tools/mesh-proof.mjs (which serves it
   in place of vendor/peerjs.min.js). It is never shipped to users:
   production always loads the real PeerJS.

   Why it exists: this sandbox blocks UDP at OS level (proven — a
   Node dgram loopback ping times out, and an in-page RTCPeerConnection
   pair never leaves ICE "new"), so real WebRTC cannot run here at
   all. The fake implements exactly the PeerJS API surface app.js
   uses (Peer open/error/connection/call, conn data/open/close,
   call stream/close/peerConnection.getStats) and moves signalling +
   data between real separate pages over a BroadcastChannel, while
   each "remote stream" is synthesised in the receiving page as an
   oscillator tone (frequency = the sender's GM_TONE_HZ) + a canvas
   video track. That makes the whole multi-guest session logic —
   roster, mesh calls, chat relay, recording sync, per-guest backup
   attribution, studio, packages — provable end to end, with only the
   UDP layer emulated. The real cross-device call stays owner-owed. */
(function () {
  const bus = new BroadcastChannel('gm-fake-peer-bus');
  let seq = 0;
  const uid = () => 'c' + (++seq) + '-' + Math.random().toString(36).slice(2, 9);

  class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
    emit(ev, ...args) { (this._h[ev] || []).slice().forEach(fn => { try { fn(...args); } catch (e) { console.error(e); } }); }
  }

  let sharedCtx = null;
  function synthRemoteStream(toneHz) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!sharedCtx) sharedCtx = new AC();
    const ctx = sharedCtx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const osc = ctx.createOscillator();
    osc.frequency.value = toneHz;
    osc.type = 'sine';
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain); gain.connect(dest); osc.start();
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 240;
    const c2 = canvas.getContext('2d');
    c2.fillStyle = 'hsl(' + (Math.round(toneHz) % 360) + ' 70% 40%)';
    c2.fillRect(0, 0, 320, 240);
    c2.fillStyle = '#fff'; c2.font = 'bold 28px sans-serif';
    c2.fillText(String(toneHz) + ' Hz', 20, 120);
    const vstream = canvas.captureStream(5);
    const out = new MediaStream();
    dest.stream.getAudioTracks().forEach(t => out.addTrack(t));
    vstream.getVideoTracks().forEach(t => out.addTrack(t));
    return out;
  }

  class FakeDataConnection extends Emitter {
    constructor(owner, remoteId, connId) {
      super();
      this._owner = owner; this.peer = remoteId; this.connectionId = connId;
      this.open = false; this.reliable = true; this._closed = false;
    }
    send(data) {
      bus.postMessage({ kind: 'data', connId: this.connectionId, to: this.peer, from: this._owner.id, payload: data });
    }
    close() {
      if (this._closed) return;
      this._closed = true; this.open = false;
      bus.postMessage({ kind: 'conn-close', connId: this.connectionId, to: this.peer });
      this.emit('close');
    }
    _deliver(payload) { this.emit('data', payload); }
    _remoteClosed() { this.open = false; this.emit('close'); }
  }

  class FakeMediaConnection extends Emitter {
    constructor(owner, remoteId, connId) {
      super();
      this._owner = owner; this.peer = remoteId; this.connectionId = connId;
      this.peerConnection = { getStats: async () => new Map() };
      this._callerTone = 440;
    }
    answer(stream) {
      bus.postMessage({ kind: 'call-answer', connId: this.connectionId, to: this.peer, from: this._owner.id, toneHz: window.GM_TONE_HZ || 440 });
      const tone = this._callerTone;
      setTimeout(() => this.emit('stream', synthRemoteStream(tone)), 30);
    }
    close() {
      bus.postMessage({ kind: 'call-close', connId: this.connectionId, to: this.peer });
      this.emit('close');
    }
    _answered(answererTone) {
      setTimeout(() => this.emit('stream', synthRemoteStream(answererTone)), 30);
    }
    _remoteClosed() { this.emit('close'); }
  }

  class FakePeer extends Emitter {
    constructor(idOrOpts, opts) {
      super();
      this.id = typeof idOrOpts === 'string' ? idOrOpts : ('fake-' + Math.random().toString(36).slice(2, 10));
      this._conns = new Map();
      this._calls = new Map();
      this._onBus = e => this._route(e.data);
      bus.addEventListener('message', this._onBus);
      setTimeout(() => this.emit('open', this.id), 10);
    }
    connect(remoteId, opts) {
      const connId = uid();
      const conn = new FakeDataConnection(this, remoteId, connId);
      this._conns.set(connId, conn);
      bus.postMessage({ kind: 'conn-request', connId, from: this.id, to: remoteId });
      setTimeout(() => { conn.open = true; conn.emit('open'); }, 30);
      return conn;
    }
    call(remoteId, stream) {
      const connId = uid();
      const call = new FakeMediaConnection(this, remoteId, connId);
      this._calls.set(connId, call);
      bus.postMessage({ kind: 'call-request', connId, from: this.id, to: remoteId, toneHz: window.GM_TONE_HZ || 440 });
      return call;
    }
    _route(msg) {
      if (!msg || msg.to !== this.id) return;
      switch (msg.kind) {
        case 'conn-request': {
          const conn = new FakeDataConnection(this, msg.from, msg.connId);
          this._conns.set(msg.connId, conn);
          this.emit('connection', conn);
          setTimeout(() => { conn.open = true; conn.emit('open'); }, 20);
          break;
        }
        case 'data': {
          const conn = this._conns.get(msg.connId);
          if (conn) conn._deliver(msg.payload);
          break;
        }
        case 'conn-close': {
          const conn = this._conns.get(msg.connId);
          if (conn) conn._remoteClosed();
          break;
        }
        case 'call-request': {
          const call = new FakeMediaConnection(this, msg.from, msg.connId);
          call._callerTone = msg.toneHz;
          this._calls.set(msg.connId, call);
          this.emit('call', call);
          break;
        }
        case 'call-answer': {
          const call = this._calls.get(msg.connId);
          if (call) call._answered(msg.toneHz);
          break;
        }
        case 'call-close': {
          const call = this._calls.get(msg.connId);
          if (call) call._remoteClosed();
          break;
        }
      }
    }
    destroy() { bus.removeEventListener('message', this._onBus); }
    disconnect() {}
    reconnect() {}
  }

  window.Peer = FakePeer;
})();
