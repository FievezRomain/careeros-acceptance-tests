Feature: Complete the V1 CareerOS journey

  # Executed by npm run test:v1-journey against isolated service HTTP endpoints.
  @BR-ACC-001 @BR-ACC-002 @BR-PRO-002 @BR-PRO-003 @BR-PRO-008
  @BR-JOB-001 @BR-JOB-002 @BR-JOB-006 @BR-JOB-007
  @BR-RES-001 @BR-RES-003 @BR-RES-004 @BR-RES-008 @BR-RES-009
  @BR-ATS-001 @BR-ATS-002 @BR-ATS-008 @BR-APP-010
  @BR-COM-001 @BR-COM-003 @BR-COM-008 @BR-COM-014 @BR-ANA-001 @BR-ANA-003 @BR-ANA-006 @BR-ANA-008
  Scenario: An owner reviews and tracks an application generated from a qualifying opportunity
    Given an authenticated synthetic account with a confirmed profile snapshot and active search criteria
    When the account captures an opportunity and daily discovery retrieves a structured offer and an unresolved link
    And Matching qualifies the structured offer against the pinned snapshot and criteria
    Then Communication records one private notification and a synthetic Telegram delivery after opt-in
    When the owner generates a PDF and DOCX from the recommendation
    Then ATS extracts the exports and assesses the pinned PDF against the selected opportunity
    When the owner approves the exact PDF and application package, records submission, and approves an in-app follow-up
    And the owner records an interview
    Then Analytics shows one detected recommendation, application and interview with an owned conversion rate
    And a different account or tenant cannot see the owner's artifacts or lifecycle observations
