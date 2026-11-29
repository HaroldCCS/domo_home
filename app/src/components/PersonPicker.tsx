import { useState } from 'react';

export interface Who {
  /** Una de las personas de la casa, o null si es otra persona. */
  person: string | null;
  /** Nombre libre: el de la otra persona, o un apodo del dispositivo ("Celular viejo"). */
  name: string;
}

/** Las personas vienen del servidor (identities.person de config/detector.json). */
export const PEOPLE_DEFAULT: string[] = [];

/** Selector de persona: las de la casa como botones, y "Otra persona" con nombre libre. */
export function PersonPicker({ people, value, onChange }: { people: string[]; value: Who; onChange: (w: Who) => void }) {
  const [other, setOther] = useState(!value.person && !!value.name);
  return (
    <div className="people">
      <div className="people__chips" role="radiogroup" aria-label="Persona">
        {people.map((p) => (
          <button
            type="button"
            key={p}
            role="radio"
            aria-checked={value.person === p}
            className={`chip ${value.person === p ? 'chip--on' : ''}`}
            onClick={() => {
              setOther(false);
              onChange({ person: p, name: value.person ? value.name : '' });
            }}
          >
            {p}
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={other}
          className={`chip ${other ? 'chip--on' : ''}`}
          onClick={() => {
            setOther(true);
            onChange({ person: null, name: '' });
          }}
        >
          Otra persona
        </button>
      </div>
      {other && (
        <input
          autoFocus
          value={value.name}
          onChange={(e) => onChange({ person: null, name: e.target.value })}
          maxLength={60}
          placeholder="Nombre de la persona"
        />
      )}
    </div>
  );
}

/** Texto para mostrar: "Ana", "Ana · Celular viejo", "Visita de Juan". */
export function whoLabel(d: { person: string | null; name: string | null }) {
  if (d.person && d.name) return `${d.person} · ${d.name}`;
  return d.person || d.name || 'Sin nombre';
}
