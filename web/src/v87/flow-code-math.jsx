import React, { createContext, useContext } from "react";
import {CodeBlock} from "../components/ChatCodeBlock";

// The AST, not whitespace, language or code length, determines whether code is
// phrasing content. Use the shared chat code renderer in block context.
export const FlowInlineContext = createContext(false);
export function FlowCode({ code, language }) {
  const inline = useContext(FlowInlineContext);
  if (!inline) return <CodeBlock language={language??""} code={code??""} preserveTrailingNewline/>;
  return <code data-oi-inline-code=""><span>{code}</span></code>;
}

// Use the caller's existing KaTeX instance and CSS-ready gate. Its own
// MathML, layout, tag placement and literal error rendering are authoritative.
export function FlowMath({ tex, inline = false, engine, ready }) {
  const Host = inline ? "span" : "div";
  const html = engine.renderToString(tex, {
    displayMode: !inline,
    throwOnError: false,
    trust: false,
    strict: "ignore",
    output: "htmlAndMathml",
  });
  return <Host dir="ltr" className="openui-intelligent-math"
    data-oi-math="" data-math-mode={inline ? "inline" : "block"}
    style={ready ? undefined : { visibility: "hidden" }}
    dangerouslySetInnerHTML={{ __html: html }} />;
}
