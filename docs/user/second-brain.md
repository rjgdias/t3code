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

Renaming a note does not change the links in other notes. The rename dialog tells you how many there are.

## Ask an agent

Ask an agent to look something up in your notes, or to note something down. Agents search and read notes through T3 Code, and are told when no note matches.

What an agent wants to add or change waits under **Suggestions**, with the reason and the thread it came from. Compare it with the current note, then approve it, edit it first, or reject it. If the note changed after the suggestion was made, T3 Code tells you before you approve.

Only you can approve a suggestion. This covers the note tools T3 Code gives agents. An agent that is allowed to run commands or edit files on that machine can still change files in the folder directly, like any other files there. See [permission modes](./permission-modes.md).

People with a [guest link](./guest-links.md) cannot open your notes.

## Get a note back

Deleted notes move to **Trash**, where you can restore them. They stay in a hidden `.trash` folder inside the notes folder until you remove them there yourself.

## Limits

- A note can be up to 1 MB of UTF-8 text.
- Images stored next to a note are not shown.
