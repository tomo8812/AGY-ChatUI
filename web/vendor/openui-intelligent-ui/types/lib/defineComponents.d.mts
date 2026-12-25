import * as _$_openuidev_react_lang0 from "@openuidev/react-lang";
import * as _$zod_v40 from "zod/v4";
import * as _$zod_v4_core0 from "zod/v4/core";
import * as _$_openuidev_lang_core0 from "@openuidev/lang-core";

//#region src/lib/defineComponents.d.ts
/**
 * Primitives the model arranges itself, plus a widget for what a model
 * cannot draw (a sandboxed HTML page). Layout is never fixed here.
 * Generic @functions let a page compute with its own state, so an answer can be
 * a working tool rather than a form sent back to the assistant.
 *
 * Importing this runs no createLibrary, so a host can spread it into its own
 * library or take a subset.
 */
declare const intelligentComponents: (_$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
  gap: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  align: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    start: "start";
    center: "center";
    end: "end";
    stretch: "stretch";
  }>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
  gap: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  align: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    start: "start";
    center: "center";
    end: "end";
    stretch: "stretch";
  }>>;
  justify: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    start: "start";
    center: "center";
    end: "end";
    between: "between";
  }>>;
  wrap: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodOptional<_$zod_v40.ZodArray<_$zod_v40.ZodAny>>;
  direction: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    row: "row";
    col: "col";
  }>>;
  gap: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  padding: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  background: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  radius: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
    xl: "xl";
    full: "full";
  }>, _$zod_v40.ZodNumber]>>;
  border: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  width: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodNumber, _$zod_v40.ZodString]>>;
  height: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodNumber, _$zod_v40.ZodString]>>;
  flex: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  align: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    start: "start";
    center: "center";
    end: "end";
    stretch: "stretch";
  }>>;
  justify: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    start: "start";
    center: "center";
    end: "end";
    between: "between";
  }>>;
  wrap: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
  columns: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  minChildWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  gap: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
  variant: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    outline: "outline";
    soft: "soft";
  }>>;
  gap: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  padding: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
  itemWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  gap: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  trigger: _$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodArray<_$zod_v40.ZodAny>]>;
  content: _$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodArray<_$zod_v40.ZodAny>]>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
  size: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
    xl: "xl";
    "2xl": "2xl";
    "3xl": "3xl";
  }>>;
  color: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodArray<_$zod_v40.ZodAny>]>;
  size: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
    xs: "xs";
  }>>;
  color: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  weight: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    normal: "normal";
    medium: "medium";
    semibold: "semibold";
  }>>;
  italic: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  lineThrough: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  tabularNums: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  maxLines: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
  color: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
  color: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    success: "success";
    neutral: "neutral";
    info: "info";
    warning: "warning";
    danger: "danger";
    purple: "purple";
    pink: "pink";
  }>>;
  icon: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
  url: _$zod_v40.ZodString;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  title: _$zod_v40.ZodString;
  description: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  marker: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  children: _$zod_v40.ZodOptional<_$zod_v40.ZodArray<_$zod_v40.ZodAny>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  items: _$zod_v40.ZodArray<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v4_core0.$ZodType<unknown, unknown, _$zod_v4_core0.$ZodTypeInternals<unknown, unknown>>]>>;
  marker: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    number: "number";
    bullet: "bullet";
    none: "none";
  }>>;
  timeline: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
  cite: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  code: _$zod_v40.ZodString;
  language: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  tex: _$zod_v40.ZodString;
  inline: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  label: _$zod_v40.ZodString;
  action: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodObject<{
    type: _$zod_v40.ZodLiteral<"open_url">;
    url: _$zod_v40.ZodString;
  }, _$zod_v4_core0.$strip>, _$zod_v40.ZodObject<{
    type: _$zod_v40.ZodLiteral<"continue_conversation">;
    context: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>, _$zod_v40.ZodObject<{
    type: _$zod_v40.ZodString;
    params: _$zod_v40.ZodOptional<_$zod_v40.ZodRecord<_$zod_v40.ZodString, _$zod_v40.ZodAny>>;
  }, _$zod_v4_core0.$strip>]>>;
  variant: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    outline: "outline";
    soft: "soft";
    solid: "solid";
    ghost: "ghost";
  }>>;
  color: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    success: "success";
    danger: "danger";
    primary: "primary";
  }>>;
  size: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
  }>>;
  icon: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  disabled: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  block: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  icon: _$zod_v40.ZodString;
  action: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodObject<{
    type: _$zod_v40.ZodLiteral<"open_url">;
    url: _$zod_v40.ZodString;
  }, _$zod_v4_core0.$strip>, _$zod_v40.ZodObject<{
    type: _$zod_v40.ZodLiteral<"continue_conversation">;
    context: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>, _$zod_v40.ZodObject<{
    type: _$zod_v40.ZodString;
    params: _$zod_v40.ZodOptional<_$zod_v40.ZodRecord<_$zod_v40.ZodString, _$zod_v40.ZodAny>>;
  }, _$zod_v4_core0.$strip>]>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  variant: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    outline: "outline";
    solid: "solid";
    ghost: "ghost";
  }>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
  action: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodObject<{
    type: _$zod_v40.ZodLiteral<"open_url">;
    url: _$zod_v40.ZodString;
  }, _$zod_v4_core0.$strip>, _$zod_v40.ZodObject<{
    type: _$zod_v40.ZodLiteral<"continue_conversation">;
    context: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>, _$zod_v40.ZodObject<{
    type: _$zod_v40.ZodString;
    params: _$zod_v40.ZodOptional<_$zod_v40.ZodRecord<_$zod_v40.ZodString, _$zod_v40.ZodAny>>;
  }, _$zod_v4_core0.$strip>]>>;
  selected: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  padding: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  background: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  radius: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
    xl: "xl";
    full: "full";
  }>, _$zod_v40.ZodNumber]>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<string | number>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<string | number>, unknown>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  type: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    number: "number";
    text: "text";
  }>>;
  placeholder: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  rules: _$zod_v40.ZodOptional<_$zod_v40.ZodObject<{
    required: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    email: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    url: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    numeric: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    min: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    max: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    minLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    maxLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    pattern: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<string>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<string>, unknown>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  placeholder: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  rows: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  rules: _$zod_v40.ZodOptional<_$zod_v40.ZodObject<{
    required: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    email: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    url: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    numeric: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    min: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    max: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    minLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    maxLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    pattern: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<string>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<string>, unknown>>;
  options: _$zod_v40.ZodArray<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodObject<{
    value: _$zod_v40.ZodString;
    label: _$zod_v40.ZodString;
  }, _$zod_v4_core0.$strip>]>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  placeholder: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  rules: _$zod_v40.ZodOptional<_$zod_v40.ZodObject<{
    required: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    email: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    url: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    numeric: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    min: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    max: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    minLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    maxLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    pattern: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<string>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<string>, unknown>>;
  options: _$zod_v40.ZodArray<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodObject<{
    value: _$zod_v40.ZodString;
    label: _$zod_v40.ZodString;
  }, _$zod_v4_core0.$strip>]>>;
  block: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<number>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<number>, unknown>>;
  min: _$zod_v40.ZodNumber;
  max: _$zod_v40.ZodNumber;
  step: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  unit: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  marks: _$zod_v40.ZodOptional<_$zod_v40.ZodArray<_$zod_v40.ZodObject<{
    value: _$zod_v40.ZodNumber;
    label: _$zod_v40.ZodString;
  }, _$zod_v4_core0.$strip>>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  checked: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<boolean>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<boolean>, unknown>>;
  label: _$zod_v40.ZodString;
  lineThrough: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  rules: _$zod_v40.ZodOptional<_$zod_v40.ZodObject<{
    required: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    email: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    url: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    numeric: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    min: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    max: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    minLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    maxLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    pattern: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<string>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<string>, unknown>>;
  options: _$zod_v40.ZodArray<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodObject<{
    value: _$zod_v40.ZodString;
    label: _$zod_v40.ZodString;
    description: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>]>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  variant: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    list: "list";
    pills: "pills";
    cards: "cards";
  }>>;
  rules: _$zod_v40.ZodOptional<_$zod_v40.ZodObject<{
    required: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    email: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    url: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    numeric: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    min: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    max: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    minLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    maxLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    pattern: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  value: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<string>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<string>, unknown>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  min: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  max: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  rules: _$zod_v40.ZodOptional<_$zod_v40.ZodObject<{
    required: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    email: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    url: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    numeric: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
    min: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    max: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    minLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    maxLength: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
    pattern: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  }, _$zod_v4_core0.$strip>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  seconds: _$zod_v40.ZodType<_$_openuidev_lang_core0.StateField<number>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.StateField<number>, unknown>>;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodAny>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  src: _$zod_v40.ZodString;
  alt: _$zod_v40.ZodString;
  aspectRatio: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  radius: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
    xl: "xl";
    full: "full";
  }>, _$zod_v40.ZodNumber]>>;
  fit: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    cover: "cover";
    contain: "contain";
  }>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  name: _$zod_v40.ZodString;
  size: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    sm: "sm";
    md: "md";
    lg: "lg";
    xl: "xl";
  }>>;
  color: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  columns: _$zod_v40.ZodArray<_$zod_v40.ZodString>;
  rows: _$zod_v40.ZodArray<_$zod_v40.ZodArray<_$zod_v40.ZodAny>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  type: _$zod_v40.ZodEnum<{
    bar: "bar";
    line: "line";
    area: "area";
    pie: "pie";
    donut: "donut";
    scatter: "scatter";
  }>;
  data: _$zod_v40.ZodArray<_$zod_v40.ZodRecord<_$zod_v40.ZodString, _$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodNumber]>>>;
  x: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  series: _$zod_v40.ZodOptional<_$zod_v40.ZodArray<_$zod_v40.ZodString>>;
  format: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    number: "number";
    percent: "percent";
  }>>;
  stacked: _$zod_v40.ZodOptional<_$zod_v40.ZodBoolean>;
  height: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  video: _$zod_v40.ZodString;
  title: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  front: _$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodArray<_$zod_v40.ZodAny>]>;
  back: _$zod_v40.ZodUnion<readonly [_$zod_v40.ZodString, _$zod_v40.ZodArray<_$zod_v40.ZodAny>]>;
  hint: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  when: _$zod_v40.ZodBoolean;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  fill: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  stroke: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  strokeWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  cx: _$zod_v40.ZodNumber;
  cy: _$zod_v40.ZodNumber;
  r: _$zod_v40.ZodNumber;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  fill: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  stroke: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  strokeWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  cx: _$zod_v40.ZodNumber;
  cy: _$zod_v40.ZodNumber;
  rx: _$zod_v40.ZodNumber;
  ry: _$zod_v40.ZodNumber;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  rx: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  fill: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  stroke: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  strokeWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  x: _$zod_v40.ZodNumber;
  y: _$zod_v40.ZodNumber;
  width: _$zod_v40.ZodNumber;
  height: _$zod_v40.ZodNumber;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  x1: _$zod_v40.ZodNumber;
  y1: _$zod_v40.ZodNumber;
  x2: _$zod_v40.ZodNumber;
  y2: _$zod_v40.ZodNumber;
  stroke: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  strokeWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  fill: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  stroke: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  strokeWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  d: _$zod_v40.ZodString;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  points: _$zod_v40.ZodString;
  fill: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  stroke: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  strokeWidth: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  text: _$zod_v40.ZodString;
  x: _$zod_v40.ZodNumber;
  y: _$zod_v40.ZodNumber;
  size: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  fill: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  anchor: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    start: "start";
    end: "end";
    middle: "middle";
  }>>;
  weight: _$zod_v40.ZodOptional<_$zod_v40.ZodEnum<{
    normal: "normal";
    medium: "medium";
    semibold: "semibold";
  }>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodUnion<[_$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>>, ...(_$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>>)[]]>>;
  transform: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  opacity: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  children: _$zod_v40.ZodArray<_$zod_v40.ZodUnion<readonly [_$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>>, ...(_$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    text: string;
    x: number;
    y: number;
    size?: number | undefined;
    fill?: string | undefined;
    anchor?: "start" | "end" | "middle" | undefined;
    weight?: "normal" | "medium" | "semibold" | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    points: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    d: string;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    x: number;
    y: number;
    width: number;
    height: number;
    rx?: number | undefined;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>> | _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    cx: number;
    cy: number;
    r: number;
    fill?: string | undefined;
    stroke?: string | undefined;
    strokeWidth?: number | undefined;
    opacity?: number | undefined;
  }>, unknown>>)[], _$zod_v4_core0.$ZodType<_$_openuidev_lang_core0.SubComponentOf<{
    children: (_$_openuidev_lang_core0.SubComponentOf<{
      text: string;
      x: number;
      y: number;
      size?: number | undefined;
      fill?: string | undefined;
      anchor?: "start" | "end" | "middle" | undefined;
      weight?: "normal" | "medium" | "semibold" | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      points: string;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      d: string;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number | undefined;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      cx: number;
      cy: number;
      r: number;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }>)[];
    transform?: string | undefined;
    opacity?: number | undefined;
  }>, unknown, _$zod_v4_core0.$ZodTypeInternals<_$_openuidev_lang_core0.SubComponentOf<{
    children: (_$_openuidev_lang_core0.SubComponentOf<{
      text: string;
      x: number;
      y: number;
      size?: number | undefined;
      fill?: string | undefined;
      anchor?: "start" | "end" | "middle" | undefined;
      weight?: "normal" | "medium" | "semibold" | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      points: string;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      d: string;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number | undefined;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }> | _$_openuidev_lang_core0.SubComponentOf<{
      cx: number;
      cy: number;
      r: number;
      fill?: string | undefined;
      stroke?: string | undefined;
      strokeWidth?: number | undefined;
      opacity?: number | undefined;
    }>)[];
    transform?: string | undefined;
    opacity?: number | undefined;
  }>, unknown>>]>>;
  viewBox: _$zod_v40.ZodString;
  label: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
  width: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodNumber, _$zod_v40.ZodString]>>;
  height: _$zod_v40.ZodOptional<_$zod_v40.ZodUnion<readonly [_$zod_v40.ZodNumber, _$zod_v40.ZodString]>>;
}, _$zod_v4_core0.$strip>> | _$_openuidev_react_lang0.DefinedComponent<_$zod_v40.ZodObject<{
  html: _$zod_v40.ZodString;
  height: _$zod_v40.ZodOptional<_$zod_v40.ZodNumber>;
  title: _$zod_v40.ZodOptional<_$zod_v40.ZodString>;
}, _$zod_v4_core0.$strip>>)[];
//#endregion
export { intelligentComponents };
//# sourceMappingURL=defineComponents.d.mts.map