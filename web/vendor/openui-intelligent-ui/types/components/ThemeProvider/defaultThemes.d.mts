import { Theme } from "@openuidev/react-components";

//#region src/components/ThemeProvider/defaultThemes.d.ts
/**
 * The Intelligent UI library's own theme keys. Each `intelligentX` key becomes the
 * `--openui-intelligent-x` variable the components read (`intelligentChart1` →
 * `--openui-intelligent-chart-1`), the same way react-components names its keys.
 *
 * Unset colour keys fall back to react-components' colours (see `shared/tokens.ts`), so a
 * `textNeutralPrimary` override reaches the library too. Only what react-components has no
 * token for gets a default below: chart colours, spacing, corner radius and the mono font.
 */
type IntelligentTheme = {
  intelligentFont?: string;
  intelligentMono?: string;
  intelligentCanvas?: string;
  intelligentHover?: string;
  intelligentPressed?: string;
  intelligentSurface?: string;
  intelligentSurfaceStrong?: string;
  intelligentInk?: string;
  intelligentInkHover?: string;
  intelligentOnInk?: string;
  intelligentMuted?: string;
  intelligentFaint?: string;
  intelligentBorder?: string;
  intelligentBorderStrong?: string;
  intelligentRangeTrack?: string;
  intelligentRangeThumb?: string;
  intelligentFocus?: string;
  intelligentGlass?: string;
  intelligentGlassHover?: string;
  intelligentGlassRing?: string;
  intelligentGlassRingHover?: string;
  intelligentShadow?: string;
  intelligentShadowSm?: string;
  intelligentInfo?: string;
  intelligentInfoSoft?: string;
  intelligentSuccess?: string;
  intelligentSuccessSoft?: string;
  intelligentWarning?: string;
  intelligentWarningSoft?: string;
  intelligentDanger?: string;
  intelligentDangerSoft?: string;
  intelligentPurple?: string;
  intelligentPurpleSoft?: string;
  intelligentPink?: string;
  intelligentPinkSoft?: string;
  intelligentBadgeNeutralSoft?: string;
  intelligentBadgeSuccess?: string;
  intelligentBadgeSuccessSoft?: string;
  intelligentBadgeWarning?: string;
  intelligentBadgeWarningSoft?: string;
  intelligentBadgeDanger?: string;
  intelligentBadgeDangerSoft?: string;
  intelligentBadgePurple?: string;
  intelligentBadgePurpleSoft?: string;
  intelligentBadgePink?: string;
  intelligentBadgePinkSoft?: string;
  intelligentChart1?: string;
  intelligentChart2?: string;
  intelligentChart3?: string;
  intelligentChart4?: string;
  intelligentChart5?: string;
  intelligentChart6?: string;
  intelligentSpaceTight?: string;
  intelligentSpaceInner?: string;
  intelligentSpaceGroup?: string;
  intelligentSpaceGroupLg?: string;
  intelligentSpaceSection?: string;
  intelligentControlGap?: string;
  intelligentFieldGap?: string;
  intelligentActionGap?: string;
  intelligentRadiusSm?: string;
  intelligentRadiusMd?: string;
  intelligentRadiusLg?: string;
  intelligentRadiusXl?: string;
  intelligentPhotoEmpty?: string;
  intelligentPhotoEmptyIcon?: string;
};
/** A theme for the library's ThemeProvider: react-components' keys plus the library's own. */
type Theme$1 = Theme & IntelligentTheme;
//#endregion
export { IntelligentTheme, Theme$1 as Theme };
//# sourceMappingURL=defaultThemes.d.mts.map