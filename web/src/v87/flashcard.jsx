import React, { useRef, useState } from "react";

const InDeck = React.createContext(false);
export function CardStage({ children, deck = false }) {
  return (
    <InDeck.Provider value={deck}>
      <div className={deck ? "oi-deck" : "oi-single"}>{children}</div>
    </InDeck.Provider>
  );
}

// Both faces stay mounted. CSS interpolates matching perspective/rotateY
// functions, including when the user reverses a flip mid-transition.
export function Flashcard({ front, back, hint, busy }) {
  const [flipped, set] = useState(false);
  const Wrapper = React.useContext(InDeck) ? React.Fragment : CardStage;
  const press = useRef(null);
  const flip = () => {
    if (!busy) set((f) => !f);
  };
  return (
    <Wrapper>
      <div
        className="oi-card"
        role="button"
        tabIndex={busy ? -1 : 0}
        aria-disabled={busy}
        aria-pressed={flipped}
        onPointerDown={(e) => {
          press.current = [e.clientX, e.clientY];
        }}
        onPointerCancel={() => {
          press.current = null;
        }}
        onClick={(e) => {
          const start = press.current;
          press.current = null;
          if (
            !e.detail ||
            (start &&
              Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 9)
          )
            flip();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!e.repeat) flip();
          }
        }}
      >
        <div className="oi-rotor">
          {[front, back].map((content, i) => (
            <div
              className="oi-face"
              key={i}
              aria-hidden={flipped !== !!i}
              inert={flipped !== !!i}
            >
              <span className="oi-face-label">{i ? "ANSWER" : "QUESTION"}</span>
              <div
                className="oi-face-body"
                data-word={typeof content === "string" ? "" : undefined}
              >
                {content}
              </div>
              <small>{i ? "タップして戻る" : hint || "タップして反転"}</small>
            </div>
          ))}
        </div>
      </div>
    </Wrapper>
  );
}
