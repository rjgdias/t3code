# Second Brain

Second Brain keeps your notes next to your threads. You read and write them in T3 Code, and agents can look things up in them and suggest changes. An agent's suggestion never changes a note until you approve it.

Open it with the brain icon in the sidebar, or with **Open Second Brain** in the command palette. To hide the icon, use the sidebar settings. Second Brain is on web and desktop.

## Choose a folder

Notes are plain `.md` files. Each environment has its own notes folder on the machine that runs it. T3 Code uses a folder of its own until you pick another with **Notes folder**. Changing the folder does not move any files.

An Obsidian vault works as it is: subfolders, frontmatter and `[[note]]` links are kept, and hidden folders such as `.obsidian` are left alone. You can keep editing the same files in Obsidian or any other program. If a file changes while you edit it, T3 Code shows both versions and overwrites nothing until you choose.

T3 Code refuses a whole drive, a network share, and folders it uses itself. Shortcuts and links that lead out of the notes folder are not followed.

With OneDrive or a similar service, keep the folder available offline. A note that exists only in the cloud may be missing from search or fail to open.

## Link notes

Write `[[Note name]]` to link to another note, or `[[Note name|other text]]` to show different text. Selecting a link to a note that does not exist creates it. Each note lists the notes that link to it.

## Rename a note and keep its links

When you rename or move a note, T3 Code lists the notes that link to it and asks before it updates them. **Only rename** leaves the links as they are. Display text, links to a section, and the rest of each note stay the same. A note whose properties cannot hold the new name is marked in the list and left as it is.

A note that changed in the meantime is left alone and listed at the end, so you can review it and try again. Keep the dialog open until it finishes: closing T3 Code halfway loses no text, but some notes can keep the old link. Only `[[links]]` are updated, not Markdown links such as `[text](note.md)`.

## See how notes connect

**Note graph**, at the top of the notes list or in the command palette, shows every note as a point and every link as a line. The more a note is linked to, the bigger its point. Drag to move around, scroll to zoom, and select a point to open its note. A hollow point is a note that does not exist yet, and selecting it creates it.

Filter by title, folder or tag, hide notes without links, and choose whether color means folder or tag. **List** shows the same connections as text.

Inside a note, **Nearby notes** shows only what is one or two links away, also as a graph or a list.

## Tag notes

Write `#tag` in the text, or list `tags` in the note's frontmatter. Use `/` for tags inside tags: choosing `#travel` also finds `#travel/lisbon`. Select a tag in the notes list, or in a note you are reading, to see the notes that have it.

Tags follow Obsidian's rules, so a number alone is not a tag, and code is ignored. T3 Code also ignores tags inside headings.

## Ask an agent

Ask an agent to look something up in your notes, or to note something down. Agents search and read notes through T3 Code, and are told when no note matches.

What an agent wants to add or change waits under **Suggestions**, with the reason and the thread it came from. Compare it with the current note, then approve it, edit it first, or reject it. If the note changed after the suggestion was made, T3 Code tells you before you approve.

Only you can approve a suggestion. This covers the note tools T3 Code gives agents. An agent that is allowed to run commands or edit files on that machine can still change files in the folder directly, like any other files there. See [permission modes](./permission-modes.md).

People with a [guest link](./guest-links.md) cannot open your notes.

### Ask for missing links

**Ask for link suggestions**, in the graph or in a note's menu, writes a request for an agent in a new draft. Nothing runs until you send it, and you can change the text and the model first. The links it proposes wait under **Suggestions** like any other change.

## Teammate memory

What a [teammate](./teammates.md#memory) remembers is kept as notes in `Colegas`, with a folder for each teammate. They are ordinary notes: read, edit and link them here or in Obsidian, and the teammate gets the new text with your next message. Memories you archive move to `Arquivadas` inside the teammate's folder.

T3 Code refuses a memory that looks like it holds a password, key or token. If you write one into a memory note yourself, the note stays but the teammate is not given it. A suggestion about that note hides the text; open the note itself to see it. This is a guess and can miss some, so do not keep secrets in your notes.

## Get a note back

Deleted notes move to **Trash**, where you can restore them. They stay in a hidden `.trash` folder inside the notes folder until you remove them there yourself.

## Limits

- A note can be up to 1 MB of UTF-8 text.
- The graph shows up to 10,000 notes and 40,000 links.
- Images stored next to a note are not shown.
