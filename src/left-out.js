/**
 * The fields SandForge wrote its records without. An apply that leaves some
 * out ends with 0 all the same, each in its answer (`env apply --json`): a
 * column of the org is empty, and only this says so.
 */

const list = (value) => (Array.isArray(value) ? value : []);

/** A seed's note: "Written without A__c, B__c: this org does not have those fields, or …". */
const SEED_NOTE = /^Written without ([^:]+): (.+?)\.?$/s;

function ofSeed(answer) {
  return list(answer?.result?.objectResults).flatMap(({ objectApiName, notes }) =>
    list(notes).flatMap((note) => {
      const [, fields, why] = SEED_NOTE.exec(note) ?? [];
      return fields ? [{ object: objectApiName, fields: fields.split(', '), why }] : [];
    }),
  );
}

const REMOVED = {
  'not-in-target': 'the org does not have it, or hides it from its admin',
  'not-createable': 'the admin of the org may not set it',
  'may-hold-masks': 'the org encrypts it, and the dataset may hold masks in place of its values',
};

/**
 * A load of a frozen dataset, or a checkpoint replayed, whose report is the
 * same: the fields taken out of the records first, then those the org refused.
 */
function ofLoad(answer) {
  const posted = list(answer?.posted).findLast(({ type }) => type === 'frozen:load:response');
  const report = posted?.payload?.report ?? answer?.result;
  const removed = list(report?.alignment?.removals).map(({ objectApiName, field, reason }) => ({
    object: objectApiName,
    fields: [field],
    why: REMOVED[reason] ?? reason,
  }));
  const refused = list(report?.perObject).flatMap(({ objectApiName, writtenWithoutFields }) =>
    list(writtenWithoutFields?.fields)
      // One given another value by the rule of its picklist is not empty.
      .filter(({ replacedWith }) => replacedWith === undefined)
      .map(({ field, refusedBy, rows }) => ({
        object: objectApiName,
        fields: [field],
        why: `a ${String(refusedBy).replace('-', ' ')} refused its value in ${rows} record${rows === 1 ? '' : 's'}`,
      })),
  );
  return [...removed, ...refused];
}

const NOT_TAKEN = {
  absent: 'the org does not have it',
  hidden: 'the org hides it from its admin',
  'not-creatable': 'the admin of the org may not set it',
  unclassified: 'the org does not have it, or hides it from its admin',
};

/** A clone from another org: the fields that share an object and a reason, together. */
function ofClone(answer) {
  const alike = Map.groupBy(
    list(answer?.result?.fieldsNotWritten),
    ({ objectApiName, reason }) => `${objectApiName} ${reason}`,
  );
  return [...alike.values()].map((entries) => ({
    object: entries[0].objectApiName,
    fields: entries.map(({ field }) => field),
    why: NOT_TAKEN[entries[0].reason] ?? entries[0].reason,
  }));
}

/**
 * @param {string} printed What `env apply --json` printed on stdout.
 * @returns {string | undefined} What to warn of, in words; undefined when no field was left out.
 */
export function leftOut(printed) {
  let found;
  try {
    found = list(JSON.parse(printed).steps).flatMap(({ answer }) => [
      ...ofSeed(answer),
      ...ofLoad(answer),
      ...ofClone(answer),
    ]);
  } catch {
    return "SandForge's answer could not be read: whether it left a field empty in the records it wrote is not known.";
  }
  if (found.length === 0) return undefined;
  const lines = found.map(
    ({ object, fields, why }) =>
      `${fields.map((field) => `${object}.${field}`).join(', ')}: ${why}`,
  );
  return [
    'SandForge left these fields empty in records it wrote:',
    ...new Set(lines),
    'A field your project deploys is hidden from the admin of the org until a permission set shows it: name that permission set in permission-sets.',
  ].join('\n');
}
