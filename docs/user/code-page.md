# Code page

On web and desktop, the Code page shows what is going on in a project's code without opening a thread. It only reads: nothing on the page commits, discards, switches branches or deletes.

Open it with **Code** in the sidebar, or search for **Open code** in the command palette. It starts on the project selected in the sidebar, then on the open thread's project, then on the last one you saw here. Change the project at the top of the page. The address keeps the project, the tab and what you opened, so you can reload it or go back.

## What each tab shows

- **Changes**: What is not committed yet in the project folder. Select a file in the list to go to it in the diff.
- **History**: The commits of the current branch. Select one to see what it changed.
- **Files**: The project's folders and files. Very large files show only their beginning, and a file that is not text says so.
- **In progress**: The project folder and its worktrees, with who works in each one, how many files changed, and whether someone there waits for you. A worktree created outside T3 Code is listed, but its changes cannot be opened here.

A folder without Git still shows its files.

## How current it is

The page updates when you open it and when you come back to it. Use **Refresh** to read again. The commits ahead and behind come from the last time the remote was fetched on that machine, because the page never fetches by itself.

## Projects on another computer

The code is read on the machine where the project is. If it disconnects, the page keeps what it already read and says so. If the page asks you to update that machine, its server is too old to be read here. Someone you gave access to needs permission to read files.
