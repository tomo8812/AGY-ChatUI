import { Library } from "@openuidev/react-lang";

//#region src/lib/library.d.ts
declare const componentGroups: ({
  name: string;
  components: string[];
  notes: string[];
} | {
  name: string;
  components: string[];
  notes?: undefined;
})[];
/**
 * Standalone library keyed on `Col` as root.
 *
 * Callers that need a prompt pass `promptOptions` to
 * `library.prompt()`.
 */
declare const library: Required<Library>;
//#endregion
export { componentGroups, library };
//# sourceMappingURL=library.d.mts.map