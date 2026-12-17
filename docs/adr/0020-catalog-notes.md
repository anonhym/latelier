# The Catalog holds Notes about structure, shared by a Family, which a trusted Agent may save unreviewed

An Agent that explores a database learns what its Collections and fields mean, and then forgets it: the next session, and the next Agent, sample the same Collections and ask the same questions. The user is no better off, since the app has no place to write that `amount` is in cents or that `status: "P"` means pending. Users who keep one Connection per client deployment would have to write it once per client.

**Decision.** L'Atelier keeps a **Catalog** for each Connection: its **Notes**, its effective Reference Rules and the sampled schema. A Note is the only new thing stored. It is a short plain text on one Database, Collection or field path.

- **The Catalog describes data and never contains it.** There is no free-form Agent memory, no stored query result and no stored schema sample. The promise is limited on purpose: the app refuses the values it can detect in a Note (emails, ObjectIds, UUIDs, long digit runs) when an Agent wrote it and warns when the user did. It does not promise that a Note holds no personal data.
- **A Note is one plain text, with no slots.** A unit, the meaning of a code and a warning all go in the same 500 characters. The app cannot tell which words of a sentence are values, so it does not try to verify allowed values against the data.
- **A new Note is saved for the Family by default, whoever wrote it.** This differs on purpose from [X28](../../specs/X28-agent-proposals.md), where a Reference Rule an Agent proposed defaults to the one Connection it was given. A Family is by definition a set of deployments with the same schema, and a Note is about schema, so the Family is where it belongs. "This Connection only" stays one click away, and Overrides work as they do for Reference Rules ([ADR 0015](./0015-connection-families.md)).
- **Every Note is readable by the Agents of a shared Connection.** There is no private Note. A second visibility rule would have to be explained on every Note, and text that must not reach an Agent does not belong in one.
- **An Agent proposes Notes; the user accepts them.** One Proposal covers one Collection and lists each Note as a line the user can tick. The user's click is what stops a hostile document from steering an Agent into planting text that every later Agent reads.
- **The user may let one Agent save Notes without asking.** The setting is per Agent, off by default, and turned on only through a confirmation in the main process. Such a Note is an **Unreviewed Note**: marked with the Agent's name for the user, marked unreviewed for other Agents, never able to replace a Note the user wrote or reviewed, and left out of a Family Export. It reaches the whole Family at once.
- **Sampling stays live.** Nothing about a Collection's shape is cached on disk. A leading `$sample` of 50 documents reads through a random cursor on any Collection above a thousand documents, so the cost is too small to justify a copy that goes stale, differs between Family members and can hold personal data in dynamic field names.
- **A Note outlives its target.** A sample can miss a rare field, so the app never deletes a Note because a field or Collection was not seen. It says "not seen in this sample" instead.

## Considered Options

- **A general memory an Agent writes freely.** Rejected: agent clients already have one, it is the shape most likely to collect copied values, and it would be stored instructions written by whatever the Agent last read.
- **Default an Agent's Note to the single Connection, as X28 does.** Rejected: it would undo the reason Notes exist for Family users, and the user reads the full text before accepting it either way.
- **Keep an Unreviewed Note on one Connection until it is reviewed.** Rejected for the same reason. The cost is accepted: a document on one member can put unread text in front of Agents on every member, for an Agent the user chose to trust. The mark, the cap on Unreviewed Notes and the rule that they never replace a reviewed Note bound it.
- **Structured Notes with a list of allowed values the app checks with `distinct`.** Deferred. It needs a second data shape and a read on the user's server at save time, to verify something the user can read for themselves.
- **A per-Note "hide from Agents" flag.** Rejected, as above.
- **Store the sampled schema.** Rejected, as above. If sampling ever proves costly on a real deployment, a cache comes back as its own decision.

## Consequences

- Notes need an owner that is either a Connection or a Family, and resolve through one method, like Reference Rules.
- Proposals gain a second kind, with lines. "Needs you" shows both kinds.
- One Agent tool writes app state in two ways, a Proposal or a Note, depending on a setting the Agent cannot see or change. Its answer says which happened for each Note.
- Family Export gains Notes and a new file version. An older app refuses the newer file.
- Note text is written by Agents and by other people's export files, so it is served to Agents as untrusted data and shown to the user as plain text, never as markup or a link.
- SQL Engines are out of this decision. A Note on a Table or a column is a later one.
