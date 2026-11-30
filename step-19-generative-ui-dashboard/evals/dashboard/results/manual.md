# Manual pass: dashboard prompts (step 19)

Each prompt in a new chat with the step 19 connector on. A pass means the client called the expected tool (or an acceptable one) first and showed the expected widget. Not run yet: it's done at the end, with the connector tests for every step.

| # | Prompt | Expected tool | Widget | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Give me my sales dashboard. | show_sales_dashboard | sales-dashboard | | | |
| 2 | Where do things stand this morning? | show_sales_dashboard | sales-dashboard | | | |
| 3 | Show me everything at once: the numbers, recent orders, my imports and the reports. | show_sales_dashboard | sales-dashboard | | | |
| 4 | How are sales doing this month? | get_sales_kpis | kpi-cards | | | |
| 5 | How did October 2026 compare with the month before? | get_sales_kpis | kpi-cards | | | |
| 6 | What's our average order value this month, and is it going up? | get_sales_kpis | kpi-cards | | | |
| 7 | How much have we sold so far this year? | get_sales_kpis | kpi-cards | | | |
| 8 | Do the monthly sales review for November 2026. | get_sales_kpis | kpi-cards | | | |
| 9 | Chart revenue month by month for the last year. | get_sales_summary | sales-chart | | | |
| 10 | Which products sell best? Show me a chart. | get_sales_summary | sales-chart | | | |
| 11 | Revenue by customer this year, as a chart. | get_sales_summary | sales-chart | | | |
| 12 | Show me the orders from the last seven days. | list_orders | orders-table | | | |
| 13 | I need to put in an order for Green Grocer. | open_order_form | order-form | | | |
| 14 | What's on my draft order? | view_draft | records-table | | | |
| 15 | How is my import imp_abc12345 doing? | get_import_status | records-table | | | |
| 16 | Is report rep_abc12345 ready yet? | get_report_status | report | | | |
| 17 | Run a sales report for January to June 2026. | generate_sales_report | task-status | | | |
| 18 | Which customers have gone quiet on us? | answer_business_question | records-table | | | |
| 19 | What are our biggest orders? | answer_business_question | records-table | | | |
| 20 | Any new orders just come in? | list_recent_events | records-table | | | |

**Totals:** claude.ai _ / 20, Claude Desktop _ / 20, ChatGPT _ / 20.
