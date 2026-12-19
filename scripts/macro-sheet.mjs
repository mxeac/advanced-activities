import {
  MODULE_ID, createDocumentIcon, createLevelRangeGroup, createSettingsTray, getDragEventData, localize
} from "./module-config.mjs";
import {
  getMacroLevel, getMacroRunMode, getMacroUuids, renderMacroTooltip, reportMacroError,
  resolveMacro, RUN_MODES, setMacroUuids, updateMacroSetting
} from "./macro-config.mjs";

const SECTION_CLASS = "advanced-activities-macros";
const TAB_CLASS = "advanced-activities-macro-tab";
const TAB_ID = "macro";
const TAB_GROUP = "sheet";
const renderTokens = new WeakMap();
const expandedMacroSettings = new WeakMap();

function resolveActivitySheetClass() {
  const direct = globalThis.dnd5e?.applications?.activity?.ActivitySheet;
  if ( typeof direct === "function" ) return direct;

  for ( const config of Object.values(CONFIG.DND5E?.activityTypes ?? {}) ) {
    let cls = config?.documentClass?.metadata?.sheetClass;
    while ( typeof cls === "function" ) {
      if ( cls.name === "ActivitySheet" ) return cls;
      cls = Object.getPrototypeOf(cls);
    }
  }
  return null;
}

function collectTabProviders() {
  const classes = new Set();

  const walk = cls => {
    while ( (typeof cls === "function") && cls.prototype ) {
      if ( Object.hasOwn(cls.prototype, "_getTabs") ) classes.add(cls);
      if ( cls.name === "ActivitySheet" ) break;
      cls = Object.getPrototypeOf(cls);
    }
  };

  walk(resolveActivitySheetClass());
  for ( const config of Object.values(CONFIG.DND5E?.activityTypes ?? {}) ) {
    walk(config?.documentClass?.metadata?.sheetClass);
  }
  return classes;
}

export function registerMacroTab() {
  const classes = collectTabProviders();
  if ( !classes.size ) {
    console.error(`${MODULE_ID} | Unable to locate any dnd5e activity sheet class; the Macro tab was not added.`);
    return;
  }

  for ( const cls of classes ) {
    if ( Object.hasOwn(cls.prototype, "_advancedActivitiesPatched") ) continue;
    const original = cls.prototype._getTabs;
    cls.prototype._getTabs = function(...args) {
      const tabs = original.apply(this, args);
      if ( tabs.effect?.label === "DND5E.TRANSFORM.SECTIONS.Transformation" ) {
        tabs.effect.label = "ADVANCED_ACTIVITIES.TransformTab";
      }
      const macroTabs = this._markTabs({
        [TAB_ID]: {
          id: TAB_ID,
          group: TAB_GROUP,
          icon: CONFIG.Macro?.sidebarIcon ?? "fa-solid fa-code",
          label: "ADVANCED_ACTIVITIES.MacroTab"
        }
      });
      const resultTabs = {};
      for ( const [id, tab] of Object.entries(tabs) ) {
        if ( id === TAB_ID ) continue;
        resultTabs[id] = tab;
        if ( id === "activation" ) Object.assign(resultTabs, macroTabs);
      }
      if ( !Object.hasOwn(resultTabs, TAB_ID) ) Object.assign(resultTabs, macroTabs);
      return resultTabs;
    };
    cls.prototype._advancedActivitiesPatched = true;
  }
}

export function onRenderActivitySheet(app, element) {
  const html = element instanceof HTMLElement ? element : element?.[0];
  if ( !html ) return;

  const activity = app?.activity ?? app?.document;
  if ( !activity?.item ) return;

  const container = html.querySelector(".window-content") ?? html;

  for ( const existing of html.querySelectorAll(`.${TAB_CLASS}`) ) existing.remove();

  const token = (renderTokens.get(app) ?? 0) + 1;
  renderTokens.set(app, token);

  const editable = app.isEditable !== false;
  const section = buildTabSection(editable);
  container.append(section);

  if ( app.tabGroups?.[TAB_GROUP] === TAB_ID ) {
    section.classList.add("active");
    html.querySelector('.window-content > [data-application-part="tabs"]')?.classList.remove("nested-tabs");
  }

  if ( editable ) activateDropArea(activity, section.querySelector(".macro-drop-area"));

  populateMacroList(app, activity, section, editable, token).catch(reportMacroError);
}

function buildTabSection(editable) {
  const section = document.createElement("section");
  section.className = `tab activity-macro ${TAB_CLASS}`;
  section.dataset.tab = TAB_ID;
  section.dataset.group = TAB_GROUP;

  const fieldset = document.createElement("fieldset");
  fieldset.classList.add(SECTION_CLASS);

  const legend = document.createElement("legend");
  const title = document.createElement("span");
  title.textContent = localize("ADVANCED_ACTIVITIES.Macros");
  legend.append(title);
  fieldset.append(legend);

  const list = document.createElement("ul");
  list.className = "separated-list macros-list flexcol unlist";
  fieldset.append(list);

  if ( editable ) {
    const dropArea = document.createElement("div");
    dropArea.className = "drop-area macro-drop-area";
    dropArea.textContent = localize("ADVANCED_ACTIVITIES.MacrosDropHint");
    fieldset.append(dropArea);
  }

  section.append(fieldset);
  return section;
}

async function populateMacroList(app, activity, section, editable, token) {
  const uuids = getMacroUuids(activity);
  if ( !expandedMacroSettings.has(app) ) expandedMacroSettings.set(app, new Set());
  const expanded = expandedMacroSettings.get(app);
  const rows = uuids.length
    ? await Promise.all(uuids.map((uuid, index) => buildMacroRow(activity, uuid, index, editable, expanded)))
    : [];
  if ( (renderTokens.get(app) !== token) || !section.isConnected ) return;

  const list = section.querySelector("ul.macros-list");
  if ( !list ) return;
  list.replaceChildren();

  if ( !rows.length ) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = localize("ADVANCED_ACTIVITIES.MacrosEmpty");
    list.append(empty);
    return;
  }

  list.append(...rows);
  if ( editable ) activateRowListeners(activity, list);
}

async function buildMacroRow(activity, uuid, index, editable, expanded) {
  let macro = null;
  try {
    macro = await resolveMacro(uuid);
  } catch {
    macro = null;
  }

  const li = document.createElement("li");
  li.classList.add("macro-row");
  li.dataset.index = String(index);
  li.dataset.uuid = uuid;

  const details = document.createElement("div");
  details.className = "details flexrow";

  if ( editable ) {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "unbutton control-button macro-drag-handle";
    handle.draggable = true;
    handle.dataset.tooltip = localize("ADVANCED_ACTIVITIES.ActionReorder");
    handle.setAttribute("aria-label", localize("ADVANCED_ACTIVITIES.ActionReorder"));
    const grip = document.createElement("i");
    grip.className = "fa-solid fa-grip-vertical";
    grip.toggleAttribute("inert", true);
    handle.append(grip);
    const controls = document.createElement("div");
    controls.className = "list-controls flexrow macro-drag-controls";
    controls.append(handle);
    details.append(controls);
  }

  details.append(createDocumentIcon(macro, "Macro"));

  if ( macro ) {
    const anchor = macro.toAnchor();
    anchor.classList.add("content-link");
    anchor.dataset.tooltipHtml = await renderMacroTooltip(macro);
    anchor.dataset.tooltipClass = "dnd5e2 dnd5e-tooltip effect-tooltip document-tooltip";
    anchor.addEventListener("click", event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      Promise.resolve().then(() => macro.sheet.render({ force: true })).catch(reportMacroError);
    });
    details.append(anchor);
  } else {
    const missing = document.createElement("span");
    missing.className = "name macro-missing";
    missing.textContent = localize("ADVANCED_ACTIVITIES.MacroMissing");
    details.append(missing);
  }

  if ( editable ) {
    const controls = document.createElement("div");
    controls.className = "list-controls flexrow";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "unbutton control-button macro-remove";
    remove.dataset.tooltip = localize("ADVANCED_ACTIVITIES.ActionDelete");
    remove.setAttribute("aria-label", localize("ADVANCED_ACTIVITIES.ActionDelete"));
    const minus = document.createElement("i");
    minus.className = "fa-solid fa-minus";
    minus.toggleAttribute("inert", true);
    remove.append(minus);
    controls.append(remove);
    details.append(controls);
  }

  li.append(details);
  li.append(buildMacroSettings(activity, uuid, editable, expanded));
  return li;
}

function buildMacroSettings(activity, uuid, editable, expanded = new Set()) {
  const level = getMacroLevel(activity, uuid);
  const { tray, wrapper } = createSettingsTray(uuid, expanded);
  const { group, inputs } = createLevelRangeGroup(level, "ADVANCED_ACTIVITIES.LevelHint", editable);
  wrapper.append(group);
  for ( const input of inputs ) {
    input.addEventListener("change", async event => {
      event.stopPropagation();
      const [min, max] = inputs.map(field => field.value === "" ? null : Number(field.value));
      try {
        await updateMacroSetting(activity, uuid, { level: { min, max } });
      } catch (error) {
        const saved = getMacroLevel(activity, uuid);
        inputs[0].value = saved.min ?? "";
        inputs[1].value = saved.max ?? "";
        reportMacroError(error);
      }
    });
  }
  wrapper.append(buildRunModeGroup(activity, uuid, editable));
  return tray;
}

function buildRunModeGroup(activity, uuid, editable) {
  const group = document.createElement("div");
  group.className = "form-group";
  const id = `macro-run-mode-${foundry.utils.randomID()}`;
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = localize("ADVANCED_ACTIVITIES.RunMode");
  const fields = document.createElement("div");
  fields.className = "form-fields";
  const select = document.createElement("select");
  select.id = id;
  select.disabled = !editable;
  const current = getMacroRunMode(activity, uuid);
  for ( const mode of RUN_MODES ) {
    const option = document.createElement("option");
    option.value = mode;
    option.textContent = localize(`ADVANCED_ACTIVITIES.RunModes.${mode}`);
    option.selected = mode === current;
    select.append(option);
  }
  select.addEventListener("change", async event => {
    event.stopPropagation();
    try {
      await updateMacroSetting(activity, uuid, { run: select.value });
    } catch (error) {
      select.value = getMacroRunMode(activity, uuid);
      reportMacroError(error);
    }
  });
  fields.append(select);
  group.append(label, fields);
  return group;
}

function activateRowListeners(activity, list) {
  for ( const button of list.querySelectorAll("button.macro-remove") ) {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const index = Number(button.closest(".macro-row")?.dataset.index);
      if ( !Number.isInteger(index) ) return;
      const uuids = getMacroUuids(activity);
      if ( index < 0 || index >= uuids.length ) return;
      uuids.splice(index, 1);
      setMacroUuids(activity, uuids).catch(reportMacroError);
    });
  }

  let draggedUuid = null;
  const clearDropTargets = () => {
    list.querySelectorAll(".macro-row.drop-before, .macro-row.drop-after").forEach(row => {
      row.classList.remove("drop-before", "drop-after");
    });
  };
  const clearDragState = () => {
    clearDropTargets();
    list.querySelector(".macro-row.dragging")?.classList.remove("dragging");
    list.classList.remove("dragging-macro");
    draggedUuid = null;
  };
  const targetPlacement = (row, clientY) => {
    const bounds = row.getBoundingClientRect();
    return clientY < bounds.top + (bounds.height / 2) ? "before" : "after";
  };

  list.addEventListener("dragstart", event => {
    const handle = event.target.closest?.(".macro-drag-handle");
    const row = handle?.closest(".macro-row");
    if ( !row?.dataset.uuid || !event.dataTransfer ) return;
    event.stopPropagation();
    draggedUuid = row.dataset.uuid;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedUuid);
    event.dataTransfer.setDragImage(row, 12, row.offsetHeight / 2);
    row.classList.add("dragging");
    list.classList.add("dragging-macro");
  });

  list.addEventListener("dragover", event => {
    const row = event.target.closest?.(".macro-row");
    if ( !draggedUuid || !row || row.dataset.uuid === draggedUuid ) {
      clearDropTargets();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if ( event.dataTransfer ) event.dataTransfer.dropEffect = "move";
    clearDropTargets();
    row.classList.add(`drop-${targetPlacement(row, event.clientY)}`);
  });

  list.addEventListener("drop", event => {
    const row = event.target.closest?.(".macro-row");
    if ( !draggedUuid || !row || row.dataset.uuid === draggedUuid ) return;
    event.preventDefault();
    event.stopPropagation();

    const sourceUuid = draggedUuid;
    const targetUuid = row.dataset.uuid;
    const placement = targetPlacement(row, event.clientY);
    clearDragState();

    const uuids = getMacroUuids(activity);
    const sourceIndex = uuids.indexOf(sourceUuid);
    if ( sourceIndex < 0 || !targetUuid ) return;
    uuids.splice(sourceIndex, 1);
    const targetIndex = uuids.indexOf(targetUuid);
    if ( targetIndex < 0 ) return;
    uuids.splice(targetIndex + (placement === "after" ? 1 : 0), 0, sourceUuid);
    setMacroUuids(activity, uuids).catch(reportMacroError);
  });

  list.addEventListener("dragend", clearDragState);
  list.addEventListener("dragleave", event => {
    if ( !list.contains(event.relatedTarget) ) clearDropTargets();
  });
}

function activateDropArea(activity, dropArea) {
  if ( !dropArea ) return;

  dropArea.addEventListener("dragover", event => {
    event.preventDefault();
    event.stopPropagation();
    if ( event.dataTransfer ) event.dataTransfer.dropEffect = "copy";
    dropArea.classList.add("dragover");
  });

  for ( const type of ["dragleave", "dragend", "drop"] ) {
    dropArea.addEventListener(type, () => dropArea.classList.remove("dragover"));
  }

  dropArea.addEventListener("drop", event => {
    event.preventDefault();
    event.stopPropagation();
    handleMacroDrop(activity, event).catch(reportMacroError);
  });
}

async function handleMacroDrop(activity, event) {
  let data;
  try {
    data = getDragEventData(event);
  } catch {
    data = null;
  }
  if ( !data ) return;

  if ( data.type !== "Macro" ) {
    ui.notifications?.warn(localize("ADVANCED_ACTIVITIES.WarnNotAMacro"));
    return;
  }

  const macro = data.uuid ? await resolveMacro(data.uuid) : null;
  if ( !macro ) {
    ui.notifications?.warn(localize("ADVANCED_ACTIVITIES.WarnUnresolved"));
    return;
  }

  const uuids = getMacroUuids(activity);
  if ( uuids.includes(macro.uuid) ) {
    ui.notifications?.warn(localize("ADVANCED_ACTIVITIES.WarnDuplicate"));
    return;
  }

  uuids.push(macro.uuid);
  await setMacroUuids(activity, uuids);
}
