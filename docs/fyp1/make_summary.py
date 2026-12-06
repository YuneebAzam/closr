"""Builds docs/fyp1/Closr_Progress_Summary.docx (one page). Run: python docs/fyp1/make_summary.py"""
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
import os

d = Document()
sec = d.sections[0]
sec.page_width, sec.page_height = Cm(21), Cm(29.7)
sec.left_margin = sec.right_margin = Cm(1.8)
sec.top_margin = sec.bottom_margin = Cm(1.4)

st = d.styles['Normal']
st.font.name = 'Arial'
st.font.size = Pt(9.5)
st.element.rPr.rFonts.set(qn('w:eastAsia'), 'Arial')
st.paragraph_format.space_after = Pt(2)


def shade(cell, hex_):
    tcPr = cell._tc.get_or_add_tcPr()
    s = OxmlElement('w:shd')
    s.set(qn('w:val'), 'clear'); s.set(qn('w:color'), 'auto'); s.set(qn('w:fill'), hex_)
    tcPr.append(s)


def heading(text):
    p = d.add_paragraph()
    p.paragraph_format.space_before = Pt(7)
    p.paragraph_format.space_after = Pt(2)
    r = p.add_run(text); r.bold = True; r.font.size = Pt(11); r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)


def bullet(text, bold_lead=None):
    p = d.add_paragraph(style='List Bullet')
    p.paragraph_format.space_after = Pt(1)
    if bold_lead:
        r = p.add_run(bold_lead + ' '); r.bold = True
    p.add_run(text)


t = d.add_paragraph()
r = t.add_run('Closr: where the project stands'); r.bold = True; r.font.size = Pt(16)
p = d.add_paragraph('Real-time sales coaching on a live call. Project CS-FYP-1115, FAST-NU Karachi. Progress summary for the supervisor.')
p.runs[0].font.size = Pt(9); p.runs[0].font.color.rgb = RGBColor(0x55, 0x55, 0x55)

heading('In one line')
d.add_paragraph('The FYP-I software is built and runs. It has not been measured yet, so we cannot claim any accuracy or speed results. '
                'The measuring tools are ready; the measuring is the next job. FYP-II features are not in this code; they are the next phase.')

heading('1. Done and working (FYP-I)')
bullet('Sign up, sign in, profile, product playbooks, knowledge documents and client records. Each user only sees their own data (enforced by the database).', 'Accounts and data.')
bullet('Listens to both sides of a call on two separate audio channels and shows a transcript that says who spoke.', 'Live call.')
bullet('Works out what the prospect just said (price worry, stalling, ready to buy), then shows one suggested line with a tone and a reason.', 'Coaching.')
bullet('Any money figure in a suggestion is checked against the salesperson\'s own documents. If it cannot be backed up, the line is held back.', 'Safety check.')
bullet('Finds the most relevant passages and trusted facts from the salesperson\'s documents (a stronger search method than before).', 'Knowledge search.')
bullet('Saves the call, its outcome and its history, even when no client was chosen.', 'After the call.')
bullet('1,132 automated checks pass without internet or paid services. Every suggestion records how long each step took.', 'Testing and timing.')

heading('2. Built, but not measured yet')
tbl = d.add_table(rows=1, cols=3)
tbl.style = 'Table Grid'
hdr = ['What we want to show', 'Tool ready?', 'What is still needed']
for i, h in enumerate(hdr):
    c = tbl.rows[0].cells[i]; c.text = ''
    run = c.paragraphs[0].add_run(h); run.bold = True; run.font.size = Pt(9)
    shade(c, 'DCE6F2')
rows = [
    ('Speed: how fast a suggestion appears (target 1.5 s for 9 in 10)', 'Yes', 'Run 20+ test calls and read the report'),
    ('Two channels identify speakers better than one mixed channel', 'Yes', 'Record 10 to 20 calls with consent'),
    ('How often the system labels the prospect\'s words correctly', 'Yes', 'Label 300 to 500 sentences by hand'),
    ('Search quality: does it find the right passage', 'Yes', 'Write 40+ test questions with answers'),
    ('Trusted facts', 'Yes', 'The team checks each starter fact (all are unchecked now)'),
]
for row in rows:
    cells = tbl.add_row().cells
    for i, v in enumerate(row):
        cells[i].text = ''
        run = cells[i].paragraphs[0].add_run(v); run.font.size = Pt(9)
for row in tbl.rows:
    row.cells[0].width = Cm(8.2); row.cells[1].width = Cm(2.2); row.cells[2].width = Cm(7.0)

heading('3. Planned for FYP-II')
bullet('Brief before a call, summary and review after it, a remembered record per client, tracking which suggestions were used, and the outbound calling mode.', 'Not yet built:')
bullet('Checking promises in suggestions (refunds, guarantees), starting an answer before the prospect finishes, deleting calls and clients, and automatic clean-up of old data.', 'Also not built:')
bullet('Show an error and allow a retry if saving a call fails; replace connection tokens in web addresses with short-lived tickets; check IDs in requests.', 'Safety and reliability fixes:')
bullet('A trial with real salespeople, usability results, testing on Windows and Mac, the final report and a paper.', 'Evaluation:')

heading('4. Things to be open about')
bullet('The database set-up script was rebuilt from the code, not from the original project. It should be compared with the real database.')
bullet('For the demo the language model is Google Gemini, not OpenAI. Speed and quality seen in the demo are not the figures to report.')
bullet('This code contains FYP-I only. Features outside the project (admin panel, meeting bot, share links, billing, practice mode) were removed from it.')
bullet('Some checks need a live run with real keys and have not been done: the demo call end to end, a two-channel recording, and the speed test.')

d.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'Closr_Progress_Summary.docx'))
print('ok')
