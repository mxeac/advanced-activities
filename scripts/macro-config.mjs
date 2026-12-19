import { MODULE_ID, isValidLevelRange, localize } from "./module-config.mjs";

export const FLAG_KEY = "macros";

function validateMacroEntries(entries) {
  if ( entries.some(entry => typeof entry?.id !== "string" || !entry.id
    || typeof entry.uuid !== "string" || !entry.uuid)
    || new Set(entries.map(entry => entry.id)).size !== entries.length ) {
    throw new Error(localize("ADVANCED_ACTIVITIES.MacroEntriesInvalid"));
  }
  return entries;
}

export function getMacroEntries(activity) {
  const stored = activity?.flags?.[MODULE_ID]?.[FLAG_KEY] ?? [];
  if ( !Array.isArray(stored) ) throw new Error(localize("ADVANCED_ACTIVITIES.MacroEntriesInvalid"));
  return foundry.utils.deepClone(validateMacroEntries(stored));
}

export async function setMacroEntries(activity, entries) {
  validateMacroEntries(entries);
  const ids = new Set(entries.map(entry => entry.id));
  const settings = getMacroSettings(activity).filter(setting => ids.has(setting.id));
  await activity.update({
    [`flags.${MODULE_ID}.${FLAG_KEY}`]: entries,
    [`flags.${MODULE_ID}.macroSettings`]: settings
  });
}

export function getMacroSettings(activity) {
  const settings = activity?.flags?.[MODULE_ID]?.macroSettings ?? [];
  if ( !Array.isArray(settings) || settings.some(setting => !setting || typeof setting.id !== "string"
    || typeof setting.uuid !== "string"
    || !setting.level || typeof setting.level !== "object") ) {
    throw new Error(localize("ADVANCED_ACTIVITIES.LevelInvalid"));
  }
  return settings;
}

function findMacroSetting(activity, entry) {
  return getMacroSettings(activity).find(setting => setting.id === entry.id);
}

export function getMacroLevel(activity, entry) {
  const level = findMacroSetting(activity, entry)?.level ?? {};
  const { min = null, max = null } = level;
  if ( !isValidLevelRange({ min, max }) ) {
    throw new Error(localize("ADVANCED_ACTIVITIES.LevelInvalid"));
  }
  return { min, max };
}

export const RUN_MODES = Object.freeze(["manual", "before", "after"]);

export function getMacroRunMode(activity, entry) {
  const setting = findMacroSetting(activity, entry);
  return RUN_MODES.includes(setting?.run) ? setting.run : "manual";
}

export async function updateMacroSetting(activity, entry, changes) {
  const current = findMacroSetting(activity, entry);
  const setting = {
    id: entry.id,
    uuid: entry.uuid,
    level: { min: current?.level?.min ?? null, max: current?.level?.max ?? null },
    run: getMacroRunMode(activity, entry),
    ...changes
  };
  if ( !isValidLevelRange(setting.level) ) throw new Error(localize("ADVANCED_ACTIVITIES.LevelInvalid"));
  if ( !RUN_MODES.includes(setting.run) ) setting.run = "manual";
  const settings = getMacroSettings(activity).filter(saved => saved.id !== entry.id);
  if ( setting.level.min !== null || setting.level.max !== null || setting.run !== "manual" ) settings.push(setting);
  await activity.update({ [`flags.${MODULE_ID}.macroSettings`]: settings });
}

export function isMacroLevelEligible(activity, entry) {
  const { min, max } = getMacroLevel(activity, entry);
  if ( min === null && max === null ) return true;
  const level = activity?.relevantLevel;
  if ( !Number.isFinite(level) ) throw new Error(localize("ADVANCED_ACTIVITIES.LevelUnavailable"));
  return level >= (min ?? 0) && level <= (max ?? Infinity);
}

export async function resolveMacro(uuid) {
  const macro = await fromUuid(uuid);
  return macro?.documentName === "Macro" ? macro : null;
}

export async function resolveMacroTarget(uuid) {
  const document = await fromUuid(uuid);
  const actor = document?.actor ?? document;
  if ( !actor ) throw new Error(localize("ADVANCED_ACTIVITIES.TargetMissing"));
  if ( !actor.isOwner ) return null;
  return { uuid, document, actor, token: document?.object ?? actor.token?.object ?? null };
}

export function renderMacroTooltip(macro) {
  return foundry.applications.handlebars.renderTemplate(
    "systems/dnd5e/templates/effects/parts/effect-tooltip.hbs",
    { effect: macro, properties: [localize(`TYPES.Macro.${macro.type}`)] }
  );
}

export function reportMacroError(error) {
  const message = error?.message ?? String(error);
  console.error(`${MODULE_ID} | Macro configuration failed: ${message}`, error);
  ui.notifications.error(message);
}
