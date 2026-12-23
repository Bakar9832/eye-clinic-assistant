# 90-second walkthrough: one visit, both sides

A script for recording the demo. It starts on `/try`, which needs no login and no server, so
the first 40 seconds can't fail. Every name, email and date of birth on screen is made up.

## Before you record

- Run `demo-accounts` once and `demo-day` on the day you record ([deployment.md](deployment.md)),
  so the patient has a past care plan.
- Open two browser windows at laptop size:
  1. **Visitor**: `/try`, not logged in.
  2. **Patient**: `hina.malik@example.com`, already on `/assistant`, with the date of birth
     (12 April 1991) confirmed under Results.
- Wake the free server first: open `/assistant` a few minutes early, so the chat answers at once.
- Turn on "show clicks" in the recorder, and zoom the browser to 110% so text reads on a small screen.
- Log in before you start recording, so no password is typed on screen.

## The script

| Time | On screen, what to click | What to say |
|---|---|---|
| 0:00–0:08 | `/try`, top of the page. | "This is an assistant for a small eye clinic. You can try this part yourself, with no login." |
| 0:08–0:25 | **The doctor.** Click **Dry eye care**. Change one direction, for example "twice a day" to "every evening". Click **Preview and send**, then **Send to patient**. | "I'm the doctor. I start from the clinic's own list, change a direction in my own words, check what the patient will see, and send it." |
| 0:25–0:40 | **The patient's phone.** Click **Open your care plan**, type the date shown (14 March 1988), click **Show my care plan**. Scroll to the direction you changed. | "Now I'm the patient. The email doesn't say what's in the plan, and the link asks for my date of birth. Here it is, word for word." |
| 0:40–0:47 | **The front desk.** Point at the **Care plan opened** badge and the line below it. | "The front desk sees that it was opened, but can't read it. And the AI saw none of it." |
| 0:47–1:07 | Patient window, `/assistant`. Click the microphone (**Speak instead of typing**), say the request, click it again to stop, check the text and press Enter. Click the time on the offer card to book. | "Booking works by voice." *(Speak:)* "Can I see Dr Sana tomorrow for an eye test?" *(Then:)* "The AI suggests a time, but the code checks that the doctor and the technician are both free, and the database blocks double booking." |
| 1:07–1:20 | Same chat. Type **Which drops did the doctor mean?** and send. The care plan card appears. | "Later the patient asks which drops. The AI can't answer that, because it never sees the plan. It shows the doctor's words and offers a call back." |
| 1:20–1:30 | The front page, "The AI talks, the code decides", then the GitHub link. | "The AI talks, the code decides. It's tested on 74 scripted conversations. Try it yourself, and the code is on GitHub." |

## If something goes wrong while recording

- **A mistake on `/try`:** finish the round and click **Start again**, or reload the page. Nothing was saved.
- **The chat says it's waking up:** wait for it; the server sleeps on the free plan. Cut that part out in editing.
- **Voice picks up a wrong word:** fix it in the message box before sending. That's the point of showing the text first, so it can stay in the video.
- **No free slot tomorrow:** ask for "next week" instead.
