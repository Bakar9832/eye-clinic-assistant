# 90-second walkthrough: one visit, start to finish

A script for recording the demo. Every name, email and date of birth on screen is made up.

## Before you record

- Open three browser windows, logged in ahead of time:
  1. **Patient**, laptop size: the demo patient (`demo.patient@example.com`), already on `/assistant`, with the date of birth confirmed under Results.
  2. **Staff**, laptop size: `reception@clinic.example` on the Schedule, today.
  3. **Phone**, an emulated phone (390 px wide) or a real phone, with a fresh window.
- Log the doctor (`dr.ayesha@clinic.example`) in on a second staff profile, so switching is one click.
- Wake the free server first: open `/assistant` a minute early, so the chat answers at once.
- Book a slot for the demo patient for today, or pick a time that is free today, so the front desk and the doctor can act on it.
- Turn on "show clicks" in the recorder, and zoom the browser to 110% so text reads on a small screen.

## The script

| Time | On screen, what to click | What to say |
|---|---|---|
| 0:00–0:10 | The front page, top of the page. Scroll slowly past "One visit, start to finish". | "This is a booking assistant for a small eye clinic. Patients book by chat or voice, and leave with the doctor's instructions on their phone. Anything medical goes to a person." |
| 0:10–0:25 | Click **Try the assistant**. In the patient window, click the microphone (**Speak instead of typing**) and say the request. Click it again to stop, check the text in the box, press Enter. Click the time on the offer card to book. | "I'll book by voice." *(Speak:)* "Can I see Dr Ayesha this afternoon for an eye test?" *(Then:)* "The speech becomes text I can check first. The AI suggests a time, but the code checks the doctor and the technician are both free before it's offered, and the database blocks double booking." |
| 0:25–0:35 | The ticket card appears. Pause one second on the reference code. | "I get a booking reference straight away." |
| 0:35–0:45 | Staff window, reception. Find the patient's row and click **Check in**. | "At the clinic, the front desk checks the patient in. Reception can see the day and the bookings, but not the doctor's note or the care plan." |
| 0:45–1:05 | Switch to the doctor. On the row, click **Record outcome**, choose **No change**, type a short note and click **Save outcome**. Then click **Add care plan**, **Dry eye care**, **Preview and send**, **Send to patient**. | "The doctor records the outcome and a note in their own words. Then a care plan: items from the clinic's own list, with directions the doctor can edit. What they preview is exactly what the patient gets. The badge changes to Sent." |
| 1:05–1:15 | Phone window. Open the link from the email (or the front desk's **Copy link**), type the date of birth, and the plan opens. | "The patient gets a private link by email. It asks for their date of birth, locks after five wrong tries and expires in 30 days." |
| 1:15–1:25 | Patient window, the chat. Type **Which drops did the doctor mean?** and send. The care plan card appears. | "Later the patient asks which drops. The AI never sees what the doctor wrote: it can only show the plan, word for word, and offer a call back." |
| 1:25–1:30 | Cut back to the front page, "The AI talks, the code decides", then the GitHub link. | "The AI talks, the code decides. It's tested on 74 scripted conversations. The code is on GitHub." |

## If something goes wrong while recording

- **The chat says it's waking up:** wait for it; the server sleeps on the free plan. Cut that part out in editing.
- **Voice picks up a wrong word:** fix it in the message box before sending. That's the point of showing the text first, so it can stay in the video.
- **No free slot this afternoon:** ask for "tomorrow morning" instead and skip the check-in step, or book the visit from the staff app beforehand.
