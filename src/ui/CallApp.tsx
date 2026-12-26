import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Compositor, type CompositorMode, type Person } from '../ar/compositor';
import { listCharacters, addCharacter, removeCharacter, type CharacterDef } from '../ar/characters';
import { enrol, forget, listEnrolments } from '../ar/recognise';
import type { Enrolment } from '../ar/matching';
import { Call, fetchIce, newRoomCode, type CallState } from '../call/peer';
import { PersonCard, CharacterPanelParts, ErrorText } from './panels';
import './callApp.css';

const ROOM_PATH = /^\/call\/([A-Za-z0-9_-]{22})\/?$/;

function roomFromPath(): string | null {
  const m = ROOM_PATH.exec(window.location.pathname);
  return m ? m[1] : null;
}

export function cameraErrorText(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access was refused. Allow the camera in your browser settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The camera is in use by another app. Close it and try again.';
  return 'The camera could not be started.';
}

const CALL_TEXT: Partial<Record<CallState, string>> = {
  connecting: 'Connecting...',
  waiting: 'Waiting for the other person. Send them the link.',
  reconnecting: 'Connection lost. Reconnecting...',
  peer_left: 'The other person left. They can come back with the same link.',
  room_full: 'This room already has two people.',
  connection_lost: 'Connection lost. Check your network and join again.',
  closed: 'You left the call.',
};

interface Cam {
  status: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
}

export function CallApp() {
  const [room, setRoom] = useState<string | null>(roomFromPath);
  const [cam, setCam] = useState<Cam>({ status: 'off', error: null });
  const [people, setPeople] = useState<Person[]>([]);
  const [characters, setCharacters] = useState<CharacterDef[]>([]);
  const [characterError, setCharacterError] = useState<string | null>(null);
  const [enrolments, setEnrolments] = useState<Enrolment[]>([]);
  const [mode, setMode] = useState<CompositorMode>('window');
  const [joined, setJoined] = useState(false);
  const [callState, setCallState] = useState<CallState>('connecting');
  const [callError, setCallError] = useState<string | null>(null);
  const [relay, setRelay] = useState(true);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [copied, setCopied] = useState(false);

  const canvas = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 480;
    c.className = 'ca-canvas ca-mirror';
    c.setAttribute('aria-label', 'You');
    return c;
  }, []);
  const youHost = useRef<HTMLDivElement>(null);
  const remoteRef = useRef<HTMLVideoElement>(null);
  const parts = useRef<{
    compositor?: Compositor;
    media?: MediaStream;
    video?: HTMLVideoElement;
    unsubPeople?: () => void;
    call?: Call;
    unsubCall?: Array<() => void>;
    lastPeopleKey?: string;
  }>({});

  // The one picture is kept in the same host, so it stays alive across start and call.
  useLayoutEffect(() => {
    if (youHost.current && canvas.parentElement !== youHost.current) youHost.current.appendChild(canvas);
  });

  useEffect(() => {
    const onPop = () => setRoom(roomFromPath());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (remoteRef.current) remoteRef.current.srcObject = remote;
  }, [remote, joined]);

  const refreshCharacters = async () => {
    try {
      setCharacters(await listCharacters());
    } catch {
      setCharacterError('The character list could not be read on this device.');
    }
  };
  const refreshEnrolments = async () => {
    try {
      setEnrolments(await listEnrolments());
    } catch {
      setEnrolments([]);
    }
  };

  useEffect(() => {
    void refreshCharacters();
    void refreshEnrolments();
    return () => stopAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopAll = () => {
    const p = parts.current;
    parts.current = {};
    p.unsubCall?.forEach((u) => u());
    p.call?.hangUp();
    p.unsubPeople?.();
    p.compositor?.stop();
    p.media?.getTracks().forEach((t) => t.stop());
  };

  const handlePeople = (list: Person[]) => {
    const key = list.map((p) => `${p.faceId}|${p.name ?? ''}|${p.characterId ?? ''}`).join(';');
    if (key === parts.current.lastPeopleKey) return;
    parts.current.lastPeopleKey = key;
    setPeople(list);
  };

  const startCamera = async (): Promise<boolean> => {
    if (parts.current.compositor) return true;
    setCam({ status: 'starting', error: null });
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: true,
      });
    } catch (err) {
      setCam({ status: 'error', error: cameraErrorText(err) });
      return false;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = media;
    await video.play().catch(() => undefined);
    const compositor = new Compositor(canvas);
    try {
      await compositor.start(video);
    } catch {
      media.getTracks().forEach((t) => t.stop());
      setCam({ status: 'error', error: 'The picture could not be prepared on this device.' });
      return false;
    }
    compositor.setMode(mode);
    parts.current = { compositor, media, video, unsubPeople: compositor.onPeople(handlePeople) };
    setCam({ status: 'on', error: null });
    return true;
  };

  const stopCamera = () => {
    const p = parts.current;
    p.unsubPeople?.();
    p.compositor?.stop();
    p.media?.getTracks().forEach((t) => t.stop());
    parts.current = {};
    setPeople([]);
    setCam({ status: 'off', error: null });
  };

  const changeMode = (m: CompositorMode) => {
    setMode(m);
    parts.current.compositor?.setMode(m);
  };

  const pickCharacter = (faceId: string, id: string | null) => {
    const c = parts.current.compositor;
    if (!c) return;
    c.setCharacterFor(faceId, id);
    if (id) setCharacterError(c.characterError(id));
  };

  const reset = () => {
    const c = parts.current.compositor;
    if (c) for (const p of people) c.setCharacterFor(p.faceId, null);
    setMode('window');
    parts.current.compositor?.setMode('window');
    setCharacterError(null);
  };

  const create = () => {
    const code = newRoomCode();
    window.history.pushState({}, '', `/call/${code}`);
    setRoom(code);
    setJoined(false);
    setCallState('connecting');
    setCallError(null);
  };

  const join = async () => {
    if (!room) return;
    setCallError(null);
    if (!(await startCamera())) return;
    const media = parts.current.media;
    const compositor = parts.current.compositor;
    if (!media || !compositor) return;
    const picture = compositor.captureStream(30);
    const outgoing = new MediaStream([...picture.getVideoTracks(), ...media.getAudioTracks()]);
    const ice = await fetchIce();
    setRelay(ice.relay);
    const call = new Call({ room, stream: outgoing, iceServers: ice.iceServers });
    parts.current.call = call;
    parts.current.unsubCall = [
      call.on('state', (s) => {
        setCallState(s);
        if (s === 'room_full' || s === 'connection_lost' || s === 'closed') setRemote(null);
      }),
      call.on('remote', (s) => setRemote(s)),
      call.on('error', (msg) => setCallError(msg)),
    ];
    setJoined(true);
    await call.connect();
  };

  const leave = () => {
    const p = parts.current;
    p.unsubCall?.forEach((u) => u());
    p.call?.hangUp();
    parts.current = { ...p, call: undefined, unsubCall: undefined };
    setRemote(null);
    setJoined(false);
    setCallState('closed');
    setMuted(false);
    setCameraOff(false);
    window.history.pushState({}, '', '/call');
    setRoom(null);
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    parts.current.call?.setMuted(next);
  };

  const toggleCamera = () => {
    const next = !cameraOff;
    setCameraOff(next);
    parts.current.call?.setVideoEnabled(!next);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCallError('Copying failed. Select the address bar link and copy it.');
    }
  };

  const callMessage =
    callError ??
    (callState === 'network_blocked'
      ? relay
        ? 'Could not connect directly. Trying the relay server.'
        : 'A network is blocking the direct connection. This site has no relay server (TURN) set up, so the call may not connect on this network.'
      : joined
        ? CALL_TEXT[callState] ?? null
        : null);

  const camOn = cam.status === 'on';

  return (
    <div className="ca-root">
      <header className="ca-header">
        <span className="ca-brand">Character call</span>
        {room && <span className="ca-room-tag">Call link open</span>}
      </header>
      <main className="ca-main">
        <section className="ca-stage" aria-label="Picture">
          <div className="ca-tiles">
            <figure className="ca-tile">
              <div ref={youHost} className="ca-canvas-host" />
              {!camOn && (
                <div className="ca-overlay">
                  <p className="ca-overlay-text">
                    {cam.status === 'starting' ? 'Starting camera and loading the picture...' : 'Your camera is off'}
                  </p>
                  {cam.status !== 'starting' && (
                    <button type="button" className="ca-btn ca-btn-primary" onClick={() => void startCamera()}>
                      Start camera
                    </button>
                  )}
                </div>
              )}
              <figcaption className="ca-caption">
                You{muted ? ' (muted)' : ''}{cameraOff ? ' (camera off)' : ''}
              </figcaption>
            </figure>
            {room && (
              <figure className="ca-tile">
                {remote ? (
                  <video ref={remoteRef} className="ca-canvas" autoPlay playsInline aria-label="Other person" />
                ) : (
                  <div className="ca-canvas ca-empty">
                    {joined ? 'Waiting for the other person' : 'Join to see the other person'}
                  </div>
                )}
                <figcaption className="ca-caption">Other person</figcaption>
              </figure>
            )}
          </div>
          <ErrorText>{cam.error}</ErrorText>
          {callMessage && (
            <p className="ca-status" role={callError || callState === 'room_full' ? 'alert' : 'status'}>
              {callMessage}
            </p>
          )}
          <div className="ca-card ca-controls">
            <p className="ca-hint">Hold up both hands. Thumbs and index fingers make the window.</p>
            <div className="ca-row">
              {!room && (
                <button type="button" className="ca-btn ca-btn-primary" onClick={create}>
                  Start
                </button>
              )}
              {room && !joined && (
                <button type="button" className="ca-btn ca-btn-primary" onClick={() => void join()}>
                  Join call
                </button>
              )}
              {room && joined && (
                <>
                  <button type="button" className="ca-btn" aria-pressed={muted} onClick={toggleMute}>
                    {muted ? 'Unmute' : 'Mute'}
                  </button>
                  <button type="button" className="ca-btn" aria-pressed={cameraOff} onClick={toggleCamera}>
                    {cameraOff ? 'Camera on' : 'Camera off'}
                  </button>
                  <button type="button" className="ca-btn" onClick={() => void copyLink()}>
                    {copied ? 'Link copied' : 'Copy link'}
                  </button>
                  <button type="button" className="ca-btn ca-btn-danger" onClick={leave}>
                    Leave
                  </button>
                </>
              )}
              {camOn && (
                <button type="button" className="ca-btn" onClick={stopCamera}>
                  Stop camera
                </button>
              )}
            </div>
            <div className="ca-row" role="radiogroup" aria-label="Mode">
              {(['window', 'stay'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  className={mode === m ? 'ca-chip ca-chip-on' : 'ca-chip'}
                  onClick={() => changeMode(m)}
                >
                  {m === 'window' ? 'Window' : 'Stay'}
                </button>
              ))}
              <button type="button" className="ca-btn ca-btn-quiet" onClick={reset}>
                Reset
              </button>
            </div>
          </div>
        </section>

        <section className="ca-card ca-panel" aria-label="Characters">
          <h2 className="ca-h2">People in the picture</h2>
          {!camOn && <p className="ca-text">Start the camera to see who is in the picture.</p>}
          {camOn && people.length === 0 && (
            <p className="ca-text">No one is in the picture yet. Face the camera.</p>
          )}
          <div className="ca-people">
            {people.map((p, i) => (
              <PersonCard
                key={p.faceId}
                index={i + 1}
                person={p}
                characters={characters}
                onPick={(id) => pickCharacter(p.faceId, id)}
                onRemembered={() => void refreshEnrolments()}
                collect={(faceId) => parts.current.compositor!.collectSamples(faceId, 5)}
                enrol={enrol}
              />
            ))}
          </div>

          <CharacterPanelParts
            characters={characters}
            onAdd={async (file, name) => {
              await addCharacter(file, name);
              await refreshCharacters();
            }}
            onRemove={async (id) => {
              await removeCharacter(id);
              await refreshCharacters();
            }}
            enrolments={enrolments}
            onForget={async (id) => {
              await forget(id);
              await refreshEnrolments();
            }}
            characterError={characterError}
          />
        </section>
      </main>
    </div>
  );
}
