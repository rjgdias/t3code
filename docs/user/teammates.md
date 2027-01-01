# Teammates

A teammate is an agent with a name, a face, a job, and a conversation that stays. Use one for work you come back to, such as reviewing changes or planning the day, instead of explaining it again in a new thread.

Teammates are available on web and desktop. They belong to the environment, so every client connected to it sees the same ones.

## Create a teammate

1. Select **New teammate** in the sidebar, the command palette, or **Settings → Teammates**.
2. Describe the job in a sentence, or pick a template.
3. Review the name, face, job, project, provider, and model. You can also add a routine.
4. Select **Create teammate**.

Creating a teammate does not run a model. It opens an empty conversation, ready for your first message.

## Create a code team

**Create a code team** is under **New teammate**, in **Settings → Teammates**, and in the command palette. It suggests five people for a project: a planner, a programmer, a reviewer, a tester, and someone for documentation. Leave out anyone you do not want, and edit names, jobs, models, and permission modes before creating.

Three more are offered, and start off: **Programmer 2** and **Reviewer 2**, for [important work](#two-do-it-two-review-it-blind), and the [**Gatekeeper**](#the-gatekeeper).

- **Different points of view**: With two providers ready, one writes and the other plans and reviews. With one provider, the team uses two of its models, or the same one.
- **Careful by default**: The planner and the reviewer start in the most restricted [permission mode](./permission-modes.md) their provider offers. The others start in the mode new conversations use. Before creating, you can give each person any other mode their provider and your organization allow. The most restricted mode asks you first; it does not make the project read-only.
- **Safe to repeat**: Creating the team again only adds the roles that are missing from the project.
- **Undo creation** removes the people just created. Anyone you already edited or used stays.

Creating a team does not run a model.

## Call a teammate from any conversation

1. Type `@` in the composer and choose a teammate from the **Teammates** group. You can choose up to three.
2. Check the notice above the composer. It says who gets the message, and warns you when someone is busy or works in another project or folder.
3. Send. The message goes only to the teammates you chose; the agent of the current conversation does not run.

Each teammate works in its own conversation and gets your message with its attachments, the folder you are working in, and a link back to your conversation, which it can read when it needs more context. A card in the conversation you wrote from shows its progress and then its answer. From the card you can open the teammate's conversation, stop the request, or use the answer in your next message.

- **Busy teammates** get the request in their queue and start when they are free.
- **Only your choice in the menu calls someone.** An `@name` that is typed, pasted, or written by an agent is plain text.
- **Handoffs are limited.** Teammates can pass a request between them up to six times, which is three round trips. At the limit, or when they disagree, they stop and ask you to end the request or allow six more.
- **After a restart** of the environment, requests in progress are picked up again or shown as interrupted.

## The Maestro

The Maestro is a teammate that splits work between the others. You ask once, in one conversation, and it decides who does what, follows the work across your projects, and brings the results back. Each environment has at most one. It has a crown and comes first in the sidebar. You can still talk directly to any teammate.

**It uses more of your plan** than talking directly to one teammate: the Maestro thinks about the split, and each teammate does its part. For a small request in one project, go straight to the teammate.

### Create it

Select **Create the Maestro** under **New teammate**, in **Settings → Teammates**, or in the command palette. Besides its name, face, provider, model and permission mode, you choose:

- **Show the plan before starting**: when it involves more than one teammate, always, or never.
- **What always needs my yes**: tick the actions, and add your own.
- **Who leads each project**: one of the project's teammates, or nobody. A project without teammates offers to create a team.

Creating the Maestro does not run a model. Change any of this later with **Edit** in its menu.

### Ask and follow the plan

Write to the Maestro as to any teammate. When the plan waits for you, a card lists each job with its project and who does it. Nothing starts before you select **You can start**. To change it, select **Change the plan** and say what should be different: the new plan replaces the old one.

The card then shows how each job is going. **Stop the plan** ends the jobs in progress and does not start the others. Up to three jobs run at the same time; the others wait their turn.

### Follow everything on the board

Select the Maestro or **Board** in the sidebar, or run **Open the board** in the command palette. It gathers, on one screen:

- **What needs you**: plans to approve, actions that need your yes, teammates waiting, memory suggestions and questions about a project's rules, oldest first. You can answer most of them there.
- **Your team now**: who is working for whom, including who writes and who reviews in a pair, and what the Gatekeeper is doing.
- **The work the Maestro split**, step by step: **Decide** waits for your answer, **Divide** is what teammates are doing, and **Deliver** is what is done. Two more steps, [**Catch defects**](#catch-defects) and [**Improve**](#try-a-rule-before-you-keep-it), are about how well the team works. The rules and the results are beside it. In a narrow window, open them with **Panel**.

Write at the bottom to send the Maestro a message. For the whole conversation, select **Open the conversation with** its name. Opening the board does not run a model.

**Where it stopped**, at the top of the conversation, sums up what is in progress, what waits for you, and the decisions the Maestro kept for later plans. Select one to see the list. Delete a decision that no longer holds.

### Two do it, two review it blind

For work that is costly to get wrong, the Maestro can suggest a pair: two teammates do the same job on their own, and two others review both versions without being told who wrote each. The plan says why, and always waits for your yes, whatever you chose for showing plans.

**It costs almost twice as much**, or more if something needs correcting. On the plan, select **Use only one** to go back to a single teammate, or **Ask for two** for a job that did not suggest it. When the team lacks someone, one does the work and the plan says who is missing.

- **At most two rounds.** If the reviewers prefer the same version and find any defect in it, even a light one, its author corrects it once and it is reviewed again.
- **You decide when they do not.** If the reviewers disagree and one found a defect, a serious defect is left, or the author cannot correct what was found, a card shows both versions, what each reviewer said, and the code. Choose one, or end without choosing. When they only prefer different versions and find nothing wrong with either, one is taken without asking you, and the Maestro says so.
- **The other version is kept** until you discard it from the job on the board.
- **If one of them fails**, the others go on and the card says so.

The reviewers are not told who did it, but it is not a lock: a version can give its author away, and an agent with full access to the computer can look around. A pair needs a git repository without submodules or Git LFS.

### The Gatekeeper

The Gatekeeper takes finished changes, tries them together, runs your checks and asks for your yes before anything enters the main branch. It uses no model, and stays off until you set it up. A project has at most one.

1. Add it in **Create a code team**, then select **Set up delivery** on the board.
2. Choose the main branch and the commands that check a change. The ones suggested from the project run only if you add them.
3. Confirm that you read the commands: they run on this computer, with code the agents wrote.
4. Select **Turn on the Gatekeeper**.

What to expect:

- **Up to three changes are checked together.** If the check fails, the Gatekeeper finds the change that breaks it and sends it back to its author, at most twice. The others go on.
- **When two changes clash**, one goes on and the other waits. Its author is asked to adapt it only once the first is in.
- **Work built on other work** never enters before it. If you refuse the first, only what the second added goes on. When Git cannot tell the two apart, the second goes back to its author, who is told to take the refused part out. Read the changes before you accept it.
- **It takes only what a programmer of the team does in a Maestro's plan.** Other teammates, and conversations you start yourself, still work straight in the project's folder.
- **You decide what enters.** Select **Merge into** your branch, **Merge and send to GitHub**, or **Send back** with a comment.
- **If the branch moves** before your yes takes effect, everything is checked again and you are asked again.
- **Your own work is safe.** If you have unsaved changes in files the merge would touch, nothing is merged and the card names them. The Gatekeeper never forces, resets or deletes a branch of yours.
- **If the main branch already fails on its own**, the card says so and blames no change.

### Catch defects

**Catch defects**, on the board, shows the checks of each project that has them, with the last real result and when it ran. Give a check a name in the Gatekeeper's settings to recognize it.

To find out whether the checks would catch an error, select **Try it** under **Planted defect**. The checks first run on a separate copy of the main branch as it is. Then up to five small errors go into that copy, one at a time, and the checks run on each. Your code and branches stay as they are. No model runs, but the checks run for real: a database or service they use is touched too.

- **A defect that passed** shows the file, the line, and what was swapped. Sometimes the swap does not change what the code does, so look before you act. Then select **Ask the Maestro for tests**, which brings you a plan to approve, or **Dismiss**.
- **Deliveries go first**, and one project is tried at a time. **Stop** keeps what was already found.
- **It may find nowhere to plant.** It only uses recent JavaScript and TypeScript code, and says so when there is none. Code in other languages stays out, for safety, and the result names it.

### Try a rule before you keep it

**Improve**, on the board, compares work done with and without a rule. Select **Try a rule**, or **Try it first** on a suggestion that waits for you. A teammate can suggest a trial, but only you can start one.

1. Choose the rule: a new one, or one that already holds.
2. Choose one to three tasks: finished work to do again, or tasks you write.
3. Check who takes part and how many runs it uses of your plan: **four for each task**. Then start.

One teammate does each task twice, with the rule and without it, and two others review both without being told that a rule is being tried. The result says what each reviewer preferred and why, and opens the code of the two. Nothing changes until you keep or discard the rule, and the work of the trial never enters your project.

One to three tasks say little. Take the result as a hint, above all with one task or a tie. A trial that stops or fails has no winner.

If T3 Code restarts in the middle, the trial goes on from where it was. When a trial ends, its folders are removed, but its branches stay in your repository, with names that start with `t3/work-`. Delete them when you no longer want to look at the code.

### Let the Maestro improve the team

In its main conversation, the Maestro can propose changes to a team: create, edit or remove a teammate, or change who leads. The proposal is a card in the conversation and on the board, with the reason and the text before and after.

Take out what you do not want, edit the rest, and select **Apply**, or **Refuse**. Nothing changes before that. Removing someone shows what is lost and asks again. A proposal cannot change permissions, and one made before the team changed is refused. **How to build a good team** opens the advice the Maestro follows.

### What needs your yes

Before an action on your list, the teammate stops and a card asks for your yes in the Maestro's conversation. A yes is for that one action.

The list is a rule the teammates are given, not a lock. A teammate that ignores it can still act, and answering no cannot undo what was already done. To really block something, use the [permission mode](./permission-modes.md) too. A yes grants no permissions.

### Project leads

A lead gets the Maestro's jobs for its project and splits them between the project's other teammates. Without a lead, the Maestro talks directly to each one. A project has at most one lead. Choose it when you edit the Maestro, or with **Make project lead** in a teammate's menu.

### Project rules

Each project can have three short notes that its teammates read before they ask you: **Principles** (trade-offs, standards and what must never happen), **Goals** (priorities and how to measure them) and **Research** (how to test an idea before building it). Open them in **Rules**, on the board.

- **Create the notes**: **Create rules with an interview** asks the project's planner, or the Maestro when it has none, to interview you and suggest the three notes. This runs that teammate's model. You can also write each note yourself.
- **Nothing changes without your yes.** Teammates can only suggest changes, which wait for you on the board.
- **When the rules do not answer**: a teammate can ask you, with the options it sees. Answer, and choose whether your answer becomes a rule too. **Let them decide** makes no rule.

The rules are notes in your [Second Brain](./second-brain.md#project-rules). Like the job, they guide a teammate and do not block it.

The rules of the open project, or else of the first one in the sidebar, are one click away there. Hide them in their menu, and show them again in **Settings → General**.

### See one project in the sidebar

Select a project in the sidebar to see only the Maestro, that project's team and its rules. Select it again to see everyone. When someone in another project waits for you, a line says how many and takes you there.

### See every project

Choose **All projects** at the top of the **Canvas** to see the Maestro and all teammates, grouped by project.

### Delete it

Deleting the Maestro keeps the other teammates. Jobs that already started go on, and the ones still waiting are not done.

## See who is working on what

The **Canvas** draws one project: its teammates, the conversations that asked them for something, and the subagents they are using. Open it from the sidebar, the command palette, **Settings → Teammates**, or a teammate's page, and switch projects at the top.

- **Lines** go from whoever asked to whoever was asked, and say whether the request is queued, in progress, or waiting for you. Several requests between the same two share one line with a count.
- **Select a line** to read the request and its answer, and to stop it, try it again, or answer a handoff that reached its limit. Select a card to open its conversation.
- **Finished requests** leave the canvas after an hour. They stay in their conversations.
- **Teammates from another project** appear when they have a request with this one, with the name of their project.
- **Arrange it** by dragging the cards. Teammates stay where you left them, on this device. **Tidy up** lays them out again.

The canvas only shows what is going on: opening it does not run a model. Subagents appear when the provider reports them as threads, so some may be missing.

## Work with a teammate

- **Open it**: Select it in the sidebar. The mark on its face shows whether it is working, waiting for you, or has nothing running. The Maestro opens the [board](#follow-everything-on-the-board).
- **List or faces**: The sidebar shows a line per teammate. For a strip with only the faces, choose **Show as faces** in the section's menu, or change it in **Settings → General**.
- **Change the order**: Use the move options in the teammate's menu.
- **Find what waits for you**: Choose **Open the next one waiting for you** in the teammate's menu.
- **Its team**: Threads a teammate starts appear in the thread list by date. In the classic sidebar layout they appear under the teammate. To add a thread yourself, open the thread's menu and choose **Hand to a teammate**. This only groups the thread and sends no message. **Take out of the team** puts it back in the thread list.
- **Passing work on**: A teammate can see the others in the same environment and send work to their conversations. That starts a turn there, which uses that conversation's provider and model.
- **Edit it**: You can change everything except where it runs. A new project moves the conversation there.
- **If its project is removed**: The conversation and routines go with the project, but the teammate stays. Edit it to choose another project; opening it then starts a new conversation.

## The teammate's page

Choose **Open page** in the teammate's menu, select its name in **Settings → Teammates**, or find the page in the command palette. It has five tabs:

- **Now**: what it is doing and what waits for you.
- **Conversations**: its main conversation and the threads in its team.
- **Routines**: the messages it gets at set times.
- **Memory**: what it remembers, and what it asks to remember.
- **Job**: its instructions and how it runs.

Each tab has its own address, so you can bookmark it and use back and forward.

## Memory

A teammate can remember things between messages, such as how you like reviews written. Each memory is a note in your [Second Brain](./second-brain.md#teammate-memory), in a folder of its own.

**Nothing is remembered until you approve it.** When a teammate wants to remember, correct or forget something, it leaves a suggestion on its **Memory** tab, with the reason and the text before and after. Approve it, edit it first, or reject it. You can also select several and approve or reject them together. Suggestions that rely on something from outside your conversation, such as a web page, or whose origin is unknown, say so and must be answered one at a time. The teammate declares where a suggestion came from, so read the text before you approve it.

If the note changed after the suggestion was made, it stays unchanged and T3 Code asks you to look again.

You can also write a memory yourself with **New memory**, or edit the notes in any other program. The teammate gets the current notes with each new message, without an extra model run. Its main conversation and the threads in its team all get them. The job goes only to the main conversation.

### How much it is given

The **Memory** tab shows how much of the limit the notes use. Up to the limit, the teammate gets all of them in full. Above it, the teammate gets a list of the notes and opens the ones it needs. Notes count toward the tokens of each message, so short notes work best.

### Forget and bring back

Archiving a memory stops the teammate from being given it. The note moves to the teammate's archive, where you can restore it. Approving a request to forget does the same.

Renaming or deleting a teammate keeps its notes where they are.

### On another computer

When your notes are [in a repository](./second-brain.md#use-your-notes-on-more-than-one-computer), memory notes go with them. The teammate, its conversations and its routines stay on the computer where you made them. Create a teammate with the same name on the other computer and keep **Use the memory that already exists** selected, and it starts with that memory.

## Routines

A routine asks the teammate for something in its conversation, either at a set time or when something happens in the project. Open the teammate's menu or page and choose **Routines** to add, edit, pause, or remove them.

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
- **Delete teammate** keeps every thread and memory note, and pauses its routines. The threads go back to the thread list.

Deleting the main conversation itself also deletes its routines.

## The job is not a security barrier

The job tells the agent what to do; it cannot stop the agent from doing something else. What it may do depends on the conversation's [permission mode](./permission-modes.md), which works as in any other thread. A teammate gets no extra permissions, and nothing is approved for you. To keep a reviewer from editing files, pick a restrictive permission mode instead of relying on the job text.
