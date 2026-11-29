Feature: Track applications through the private pipeline
  @BR-ACC-001 @BR-ACC-002 @BR-APP-011
  Scenario: An authenticated person can browse only their own application pages
    Given an owned pipeline with more than one page
    When the person browses applications and opens a pinned offer
    Then the newest owned applications and their current status are shown first
    And an unauthorized response reveals no application details

  @BR-APP-001 @BR-APP-002 @BR-APP-004 @BR-APP-010 @BR-APP-011
  Scenario: The person approves an exact package and records a manual submission separately
    Given a current approved resume PDF pinned to an offer
    When the person uses it to prepare a new application draft
    Then selecting an application is limited to the pinned offer version
    And duplicates require a separate application confirmation
    And package approval binds the exact PDF and does not record a submission
    And the person must confirm a submission made through the employer channel

  @BR-APP-003 @BR-APP-005 @BR-APP-009
  Scenario: Status corrections and reopening remain visible in history
    Given a tracked application with a manual status
    When the person corrects the latest report and reopens a closed phase
    Then the prior and corrected entries remain visible
    And the reopened application is a draft in a new phase
