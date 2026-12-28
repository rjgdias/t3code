# Teammates

A teammate is an agent with a name, a face, a job, and a conversation that stays. Use one for work you come back to, such as reviewing changes or planning the day, instead of explaining it again in a new thread.

Teammates are available on web and desktop. They belong to the environment, so every client connected to it sees the same ones.

## Create a teammate

1. Select **New teammate** in the sidebar, the command palette, or **Settings → Teammates**.
2. Describe the job in a sentence, or pick a template.
3. Review the name, face, job, project, provider, and model. You can also add a routine.
4. Select **Create teammate**.

Creating a teammate does not run a model. It opens an empty conversation, ready for your first message.

## Work with a teammate

- **Open it**: Select its face in the sidebar. The mark on the face shows whether it is working, waiting for you, or has nothing running. Hover or focus the face to see its name.
- **Change the order**: Choose **Move left** or **Move right** in the teammate's menu. Faces that do not fit are under **⋯**, with a count of the ones waiting for you.
- **Find what waits for you**: Choose **Open the next one waiting for you** in the teammate's menu.
- **Its team**: Threads a teammate starts appear in the thread list by date. In the classic sidebar layout they appear under the teammate. To add a thread yourself, open the thread's menu and choose **Hand to a teammate**. This only groups the thread and sends no message. **Take out of the team** puts it back in the thread list.
- **Passing work on**: A teammate can see the others in the same environment and send work to their conversations. That starts a turn there, which uses that conversation's provider and model.
- **Edit it**: You can change everything except where it runs. A new project moves the conversation there.
- **If its project is removed**: The conversation and routines go with the project, but the teammate stays. Edit it to choose another project; opening it then starts a new conversation.

## Routines

A routine sends a message to the teammate's conversation at a set time. Open the teammate's menu and choose **Routines** to add, run, pause, or remove them.

Routines are regular [scheduled tasks](./project-settings.md#scheduled-tasks-and-webhooks) and also appear in **Settings → Scheduled tasks**, with more options. Each run can count toward your usage limits, and the environment must be running at that time.

## Hide or delete

- **Hide from sidebar** keeps the teammate and its routines running. Show it again from **Settings → Teammates** or the command palette.
- **Delete teammate** keeps every thread and pauses its routines. The threads go back to the thread list.

Deleting the main conversation itself also deletes its routines.

## The job is not a security barrier

The job tells the agent what to do; it cannot stop the agent from doing something else. What it may do depends on the conversation's [permission mode](./permission-modes.md), which works as in any other thread. A teammate gets no extra permissions, and nothing is approved for you. To keep a reviewer from editing files, pick a restrictive permission mode instead of relying on the job text.
