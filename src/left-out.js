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

/** Never the message of the org: it may quote the value, and a warning is read by anyone who sees the run. */
const refusedIn = (refusedBy, rows) =>
  `a ${String(refusedBy).replace('-', ' ')} refused its value in ${rows} record${rows === 1 ? '' : 's'}`;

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
        why: refusedIn(refusedBy, rows),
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

/**
 * A clone from another org: the fields the org takes no value of, those that
 * share an object and a reason together, those read masked, then the values
 * the org refused.
 */
function ofClone(answer) {
  const { fieldsNotWritten, encryptedFieldsLeftOut, ...refusals } = answer?.result ?? {};
  const alike = Map.groupBy(
    list(fieldsNotWritten),
    ({ objectApiName, reason }) => `${objectApiName} ${reason}`,
  );
  const notTaken = [...alike.values()].map((entries) => ({
    object: entries[0].objectApiName,
    fields: entries.map(({ field }) => field),
    why: NOT_TAKEN[entries[0].reason] ?? entries[0].reason,
  }));
  const masked = list(encryptedFieldsLeftOut).map(({ objectApiName, fields }) => ({
    object: objectApiName,
    fields,
    why: 'encrypted, and hidden from the user the source org is read as',
  }));
  return [...notTaken, ...masked, ...refusedOf(refusals)];
}

/** The values the org refused of a clone, a field and what refused it once, with its records. */
function refusedOf({ writtenWithoutFields, lookupsLeftEmptyByFilter }) {
  const refused = new Map();
  const at = (object, field, refusedBy) => {
    const key = `${object}.${field} ${refusedBy}`;
    if (!refused.has(key)) refused.set(key, { object, field, refusedBy, rows: 0 });
    return refused.get(key);
  };
  for (const { objectApiName, fields } of list(writtenWithoutFields)) {
    for (const { field, refusedBy = 'validation-rule', rows } of list(fields)) {
      // A record whose owner is inactive goes to the user it is written as: not empty.
      if (refusedBy !== 'inactive-owner') at(objectApiName, field, refusedBy).rows += rows;
    }
  }
  // Every lookup a filter refused, those above among them.
  for (const { objectApiName, field, records } of list(lookupsLeftEmptyByFilter)) {
    const lookup = at(objectApiName, field, 'lookup-filter');
    lookup.rows = Math.max(lookup.rows, records);
  }
  return [...refused.values()].map(({ object, field, refusedBy, rows }) => ({
    object,
    fields: [field],
    why: refusedIn(refusedBy, rows),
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
