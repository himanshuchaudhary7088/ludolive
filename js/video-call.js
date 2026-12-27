import { AUDIO_CONSTRAINTS, VIDEO_CONSTRAINTS } from './config.js';

/**
 * WebRTC Video & Audio Call Manager using PeerJS MediaConnections.
 */
export class VideoCallManager {
  constructor({ onRemoteStream, onRemoteStreamEnded, onLocalStreamChange, onToast }) {
    this.localStream = null;
    this.calls = new Map(); // remotePeerId -> MediaConnection
    this.remoteStreams = new Map(); // remotePeerId -> MediaStream
    this.approvedPeerIds = new Set();
    this.cameraEnabled = true;
    this.micEnabled = true;
    this.facingMode = 'user';
    this.inCall = false;

    this.onRemoteStream = onRemoteStream || (() => {});
    this.onRemoteStreamEnded = onRemoteStreamEnded || (() => {});
    this.onLocalStreamChange = onLocalStreamChange || (() => {});
    this.onToast = onToast || (() => {});
  }

  setApprovedPeers(peerIds) {
    this.approvedPeerIds = new Set(peerIds);
  }

  async hasMultipleCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return false;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'videoinput').length > 1;
    } catch {
      return false;
    }
  }

  async startLocalMedia() {
    if (!navigator.mediaDevices?.getUserMedia) {
      return { ok: false, error: 'Camera/microphone not supported in this browser or context (requires HTTPS).' };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { ...VIDEO_CONSTRAINTS, facingMode: this.facingMode },
        audio: AUDIO_CONSTRAINTS,
      });
      this.localStream = stream;
      this.cameraEnabled = true;
      this.micEnabled = true;
      this.inCall = true;
      this.onLocalStreamChange(stream);
      return { ok: true, stream };
    } catch (err) {
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Camera/mic permission denied. Continuing without video.'
          : 'Could not access camera/mic. Continuing without video.';
      this.onToast(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  callPeer(peer, remotePeerId) {
    if (!peer || !this.localStream || !this.inCall) return;
    if (!this.approvedPeerIds.has(remotePeerId)) return;
    if (this.calls.has(remotePeerId)) return;

    const call = peer.call(remotePeerId, this.localStream);
    if (call) {
      this._attachCall(call);
    }
  }

  handleIncomingCall(call) {
    if (!this.approvedPeerIds.has(call.peer)) {
      call.close();
      return;
    }
    if (this.localStream && this.inCall) {
      call.answer(this.localStream);
    } else {
      // Answer receive-only if local user denied camera or left call
      call.answer();
    }
    this._attachCall(call);
  }

  _attachCall(call) {
    const remoteId = call.peer;
    this.calls.set(remoteId, call);

    call.on('stream', (remoteStream) => {
      this.remoteStreams.set(remoteId, remoteStream);
      this.onRemoteStream(remoteId, remoteStream);
    });

    call.on('close', () => {
      this.calls.delete(remoteId);
      this.remoteStreams.delete(remoteId);
      this.onRemoteStreamEnded(remoteId);
    });

    call.on('error', () => {
      this.calls.delete(remoteId);
      this.remoteStreams.delete(remoteId);
      this.onRemoteStreamEnded(remoteId);
    });
  }

  toggleCamera() {
    if (!this.localStream) return false;
    this.cameraEnabled = !this.cameraEnabled;
    for (const track of this.localStream.getVideoTracks()) {
      track.enabled = this.cameraEnabled;
    }
    return this.cameraEnabled;
  }

  toggleMic() {
    if (!this.localStream) return false;
    this.micEnabled = !this.micEnabled;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = this.micEnabled;
    }
    return this.micEnabled;
  }

  async switchCamera() {
    if (!this.localStream || !navigator.mediaDevices?.getUserMedia) return;
    this.facingMode = this.facingMode === 'user' ? 'environment' : 'user';
    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: { ...VIDEO_CONSTRAINTS, facingMode: this.facingMode },
        audio: false,
      });
      const newTrack = newStream.getVideoTracks()[0];
      if (!newTrack) return;

      const oldTrack = this.localStream.getVideoTracks()[0];
      if (oldTrack) {
        this.localStream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      newTrack.enabled = this.cameraEnabled;
      this.localStream.addTrack(newTrack);

      for (const call of this.calls.values()) {
        const sender = call.peerConnection?.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(newTrack);
        }
      }
      this.onLocalStreamChange(this.localStream);
    } catch {
      this.onToast('Unable to switch camera.', 'error');
    }
  }

  leaveCall() {
    this.inCall = false;
    for (const call of this.calls.values()) {
      try {
        call.close();
      } catch {
        // ignore
      }
    }
    this.calls.clear();
    this.remoteStreams.clear();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
    this.onLocalStreamChange(null);
  }
}
