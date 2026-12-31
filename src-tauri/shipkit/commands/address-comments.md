---
description: Address unresolved review comments on this branch's PR, push the fixes, then reply on and resolve each thread.
argument-hint: "[reviewer or topic to focus on]"
---

Address the review feedback on this branch's PR.

1. Get the PR number: `gh pr view --json number,url`.
2. Find the threads to work on:
   - If `$ARGUMENTS` lists review threads (lines like `- path:line [thread <id>] @reviewer: comment`), those are exactly your checklist; leave every other thread alone.
   - Otherwise list the unresolved threads yourself (`$ARGUMENTS` narrows the focus if given):
     `gh api graphql -f query='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:20){nodes{author{login} body}}}}}}}' -f owner={owner} -f name={repo} -F number=<number>`
     and use each thread's `id`. Skip resolved or outdated threads and ones already fixed by later commits.
3. Fix each item. If you disagree with a comment or it needs a product decision, don't change the code for it; note it under "Needs your call" with your reasoning.
4. Run relevant checks, commit (`fix: address review feedback`), and `git push`. Note the short sha: `git rev-parse --short HEAD`.
5. For every thread you addressed, reply with one short sentence saying what changed and the commit sha, then resolve it:
   - reply: `gh api graphql -f query='mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}' -f id=<thread id> -f body='<reply>'`
   - resolve: `gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id=<thread id>`
   For a thread you disagree with, reply explaining why (one or two sentences) and leave it open. Never resolve a thread you did not address.

Finish with a checklist of each comment and what you did (fixed and resolved, or answered and left open).
