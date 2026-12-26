import { FormEvent, useState } from 'react';
import type { CharacterDef } from '../ar/characters';
import type { Enrolment } from '../ar/matching';
import type { Person } from '../ar/compositor';

export function ErrorText({ children }: { children: string | null }) {
  return children ? (
    <p className="ca-error" role="alert">
      {children}
    </p>
  ) : null;
}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface PersonCardProps {
  index: number;
  person: Person;
  characters: CharacterDef[];
  onPick: (characterId: string | null) => void;
  onRemembered: () => void;
  collect: (faceId: string) => Promise<number[][]>;
  enrol: (name: string, characterId: string, samples: number[][]) => Promise<Enrolment>;
}

export function PersonCard({ index, person, characters, onPick, onRemembered, collect, enrol }: PersonCardProps) {
  const [name, setName] = useState('');
  const [status, setStatus] = useState<'idle' | 'working' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);

  const remember = async (e: FormEvent) => {
    e.preventDefault();
    if (!person.characterId) return;
    setStatus('working');
    setError(null);
    try {
      await enrol(name, person.characterId, await collect(person.faceId));
      setStatus('done');
      onRemembered();
    } catch (err) {
      setStatus('idle');
      setError(words(err));
    }
  };

  return (
    <div className="ca-card">
      <h3 className="ca-h2">{person.name ?? `New face ${index}`}</h3>
      <div className="ca-row" role="group" aria-label="Character">
        {[{ id: null, name: 'None' }, ...characters].map((c) => (
          <button
            key={c.id ?? 'none'}
            type="button"
            className={person.characterId === c.id ? 'ca-chip ca-chip-on' : 'ca-chip'}
            aria-pressed={person.characterId === c.id}
            onClick={() => onPick(c.id)}
          >
            {c.name}
          </button>
        ))}
      </div>
      {!person.name && person.characterId && status !== 'done' && (
        <form onSubmit={remember} className="ca-controls">
          <label className="ca-text">
            Name <input className="ca-select" value={name} maxLength={40} required onChange={(e) => setName(e.target.value)} />
          </label>
          <button className="ca-btn" disabled={status === 'working'}>
            {status === 'working' ? 'Looking at your face…' : 'Remember me'}
          </button>
          <p className="ca-text">Your face numbers stay on this device. The first time can take up to a minute.</p>
        </form>
      )}
      {status === 'done' && <p className="ca-status">Remembered on this device.</p>}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

interface CharacterPanelProps {
  characters: CharacterDef[];
  onAdd: (file: File, name: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  enrolments: Enrolment[];
  onForget: (id: string) => Promise<void>;
  characterError: string | null;
}

export function CharacterPanelParts({ characters, onAdd, onRemove, enrolments, onForget, characterError }: CharacterPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const attempt = (work: Promise<void>) => {
    setError(null);
    return work.catch((err) => setError(words(err)));
  };
  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const file = data.get('file');
    if (file instanceof File) await attempt(onAdd(file, String(data.get('name'))).then(() => form.reset()));
  };
  const added = characters.filter((c) => c.kind !== 'builtin');
  return (
    <>
      <h2 className="ca-h2">Add a character</h2>
      <form onSubmit={add} className="ca-row">
        <input className="ca-select" name="name" aria-label="Character name" placeholder="Name" maxLength={40} required />
        <input className="ca-select" name="file" aria-label="Character file" type="file" accept=".glb,.png,.webp" required />
        <button className="ca-btn">Add</button>
      </form>
      <ErrorText>{error ?? characterError}</ErrorText>
      {added.map((c) => (
        <div key={c.id} className="ca-row">
          <span>{c.name}</span>
          <button type="button" className="ca-chip" onClick={() => void attempt(onRemove(c.id))}>
            Remove
          </button>
        </div>
      ))}
      {enrolments.length > 0 && <h2 className="ca-h2">Remembered people</h2>}
      {enrolments.map((p) => (
        <div key={p.id} className="ca-row">
          <span>{p.name}</span>
          <button type="button" className="ca-chip" onClick={() => void attempt(onForget(p.id))}>
            Forget
          </button>
        </div>
      ))}
    </>
  );
}
