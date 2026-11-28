Feature: Track manual application status changes

  @BR-APP-003 @BR-APP-004
  Scenario: Record and replay a confirmed submission with audit evidence
    Given the owner has moved a draft to ready for approval
    When the owner explicitly confirms a submission and adds a note
    Then the status is submitted and a single history entry records the actor, time and note
    And retrying the same command returns the original entry

  @BR-APP-009 @BR-APP-003
  Scenario: Correct the latest status without rewriting its recorded history
    Given a manually reported status was wrong
    When the owner corrects that entry to a valid status
    Then history contains the original change and its linked correction in order

  @BR-APP-005 @BR-APP-001
  Scenario: Reopen a terminal phase explicitly
    Given the owner closed the application and opened another for the same opportunity
    When the owner asks to reopen the original application
    Then reopening requires explicit confirmation of the separate active applications
    And creates a new draft phase while preserving the closed phase

  @BR-APP-003 @BR-ACC-002
  Scenario: Page through owned status history
    Given an application has status history
    Then its owner can page through the ordered entries
    And another account or tenant cannot read or change it
