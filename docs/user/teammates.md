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

A routine asks the teammate for something in its conversation, either at a set time or when something happens in the project. Open the teammate's menu and choose **Routines** to add, edit, pause, or remove them.

Routines are [scheduled tasks](./project-settings.md#scheduled-tasks-and-webhooks) and also appear in **Settings → Scheduled tasks**. Each run can count toward your usage limits, and the environment must be running.

### Start when something happens

1. In **Routines**, select **New routine**, then **When something happens**.
2. Choose the event:
   - A pull request opened or updated with new commits.
   - A comment or requested changes on a pull request.
   - CI failed on a pull request, on the main branch, or on either one.
   - An issue opened.
   - An issue assigned to you.
3. Narrow it down if you want: from whom, target branch, or label.
4. Review the text. Each event comes with a suggestion you can change.
5. Set how many runs you allow per hour and in 24 hours.

This works with projects on GitHub, using the GitHub account connected to the environment. "Me" is that account, even if several people use the environment. You do not need a tunnel or a public address: T3 Code checks GitHub every couple of minutes. No model runs and no tokens are used until an event matches.

For other services, choose **Another service, with an advanced webhook**. It opens a [webhook task](./project-settings.md#webhook-automations) for the same conversation.

What to expect:

- **Only new activity counts.** What already exists when you create or resume a routine does not start a run, and each event starts at most one.
- **Events join.** Several events on the same pull request or issue become one run.
- **Limits hold runs back.** An event over the limit waits for room, and is ignored if it waits too long.
- **The teammate does not wake itself.** Its own commits, comments, and pull requests are ignored. Because it shares your GitHub account, something you do on GitHub while it is working can be ignored too.
- **Webhooks come first.** If a webhook already sends the same events to the conversation, the routine waits and says which one.
- **Quick changes can be missed.** If CI on the main branch fails and is fixed between two checks, the routine may not see it.

**Test** shows the message the teammate would get, with a made-up event. Nothing runs until you select **Run test**. **History** lists what arrived, what ran, and what was ignored and why, with links to GitHub and the conversation.

Text from GitHub is marked as untrusted data in the message. That lowers the risk of someone steering the agent through a comment, but it is not a guarantee: choose the conversation's [permission mode](./permission-modes.md) with that in mind, especially on public repositories.

## Hide or delete

- **Hide from sidebar** keeps the teammate and its routines running. Show it again from **Settings → Teammates** or the command palette.
- **Delete teammate** keeps every thread and pauses its routines. The threads go back to the thread list.

Deleting the main conversation itself also deletes its routines.

## The job is not a security barrier

The job tells the agent what to do; it cannot stop the agent from doing something else. What it may do depends on the conversation's [permission mode](./permission-modes.md), which works as in any other thread. A teammate gets no extra permissions, and nothing is approved for you. To keep a reviewer from editing files, pick a restrictive permission mode instead of relying on the job text.
