# Second Brain

Second Brain keeps your notes next to your threads. You read and write them in T3 Code, and agents can look things up in them and suggest changes. An agent's suggestion never changes a note until you approve it.

Open it with the brain icon in the sidebar, or with **Open Second Brain** in the command palette. To hide the icon, use the sidebar settings. Second Brain is on web and desktop.

## Choose a folder

Notes are plain `.md` files. Each environment has its own notes folder on the machine that runs it. T3 Code uses a folder of its own until you pick another with **Notes folder**. Changing the folder does not move any files.

An Obsidian vault works as it is: subfolders, frontmatter and `[[note]]` links are kept, and hidden folders such as `.obsidian` are left alone. You can keep editing the same files in Obsidian or any other program. If a file changes while you edit it, T3 Code shows both versions and overwrites nothing until you choose.

T3 Code refuses a whole drive, a network share, and folders it uses itself. Shortcuts and links that lead out of the notes folder are not followed.

With OneDrive or a similar service, keep the folder available offline. A note that exists only in the cloud may be missing from search or fail to open.

## Use your notes on more than one computer

Keep the notes in a Git repository of their own, and every computer that links it has the same notes. T3 Code sends and receives the changes for you.

The computer that runs your environment needs [Git](https://git-scm.com/downloads) and a sign-in that Git can use. For GitHub, run `gh auth login` on it. T3 Code never asks for a password or token here.

### Link the first computer

1. Select **Sync notes** at the top of the notes list, or run **Keep notes in a repository** in the command palette.
2. Choose **Create a private repository** to make one on your GitHub, or **Use one that exists** and paste its address.
3. Check the review. It shows what would be joined, and which notes would stay behind. Nothing changes until you confirm.

Use a repository only for notes. T3 Code refuses one that holds code or belongs to a project you have open, and a notes folder inside one. Prefer a private repository: anyone can read a public one, and what was already sent stays in its history.

### Link the next computer

Do the same there with **Use one that exists** and the same address. Notes that are already on that computer are joined with the ones in the repository. None is deleted.

Changes go up a few seconds after you stop writing and come down every 2 minutes, while T3 Code is running. Changes made in another program, such as Obsidian, go up within those 2 minutes. Without internet, keep writing: the changes wait and go up later. Select the sync status to sync right away, open the repository, or turn sync off.

### When two computers change the same note

Changes in different parts of a note are joined. If both computers changed the same part, T3 Code keeps both versions as two notes and lists them in the sync panel. Compare them there, copy what you want into one, and delete the other.

Deleting a note deletes it on the other computers too, where it goes to **Trash**. A note deleted on one computer and changed on another is kept.

### What stays on each computer

- Notes that look like they hold a password, key or token, until you remove it or choose **Send anyway**. This is a guess and can miss some.
- Trash, hidden folders such as `.obsidian`, and anything your `.gitignore` lists.
- Images and other attachments, except ones up to 10 MB that are already in the repository. Files kept with Git LFS are left as they are.
- Pending suggestions, and [teammates](./teammates.md#memory) themselves. Only their memory notes travel.

### Use one sync program at a time

If OneDrive, Obsidian Sync or a plugin such as Obsidian Git already syncs the folder, turn it off for that folder first. Two programs moving the same files can make notes appear twice.

**Turn off sync** keeps the notes both on the computer and in the repository. Link the repository again to continue.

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

People with a [guest link](./guest-links.md) cannot open your notes or see what the note tools read. They still see what the agent writes about them in its replies.

### Ask for missing links

**Ask for link suggestions**, in the graph or in a note's menu, writes a request for an agent in a new draft. Nothing runs until you send it, and you can change the text and the model first. The links it proposes wait under **Suggestions** like any other change.

## Teammate memory

What a [teammate](./teammates.md#memory) remembers is kept as notes in `Colegas`, with a folder for each teammate. They are ordinary notes: read, edit and link them here or in Obsidian, and the teammate gets the new text with your next message. Memories you archive move to `Arquivadas` inside the teammate's folder.

T3 Code refuses a memory that looks like it holds a password, key or token. If you write one into a memory note yourself, the note stays but the teammate is not given it. A suggestion about that note hides the text; open the note itself to see it. This is a guess and can miss some, so do not keep secrets in your notes.

## Project rules

The [rules of a project](./teammates.md#project-rules) are up to three notes in `Regras`, in a folder for each project: `principios.md`, `metas.md` and `pesquisa.md`. Edit them here or in Obsidian, and the project's teammates get the new text with the next message. If you rename the folder, choose it again in **Rules**, in the Central. As with memories, a rule that looks like it holds a password, key or token is not given to teammates.

## Get a note back

Deleted notes move to **Trash**, where you can restore them. They stay in a hidden `.trash` folder inside the notes folder until you remove them there yourself.

## Limits

- A note can be up to 1 MB of UTF-8 text.
- The graph shows up to 10,000 notes and 40,000 links.
- Images stored next to a note are not shown.
