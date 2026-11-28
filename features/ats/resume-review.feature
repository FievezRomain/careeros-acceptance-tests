Feature: Review and regenerate an assessed resume PDF

  @BR-ATS-010 @BR-ATS-002 @BR-ATS-003 @BR-ATS-004 @BR-ATS-007 @BR-ATS-009
  Scenario: Read ATS evidence for the PDF and offer shown in the review
    Given the owner is viewing a generated PDF and its pinned offer
    When the owner runs ATS checks
    Then the technical structure, offer wording and eligibility findings are shown with their evidence and limitations

  @BR-ATS-010 @BR-ATS-006 @BR-RES-004 @BR-RES-005
  Scenario: Review a new version after regeneration
    Given an approved PDF with an ATS assessment
    When the owner regenerates the resume
    Then the new PDF opens without the previous report or approval
    And a fresh check requests the new PDF version

  @BR-ATS-010 @BR-ATS-005 @BR-ATS-006 @BR-ATS-009
  Scenario: Keep the PDF accessible when evidence is unavailable
    Given the owner can preview the PDF
    When the ATS service cannot establish the report or returns unrelated or stale evidence
    Then the review explains which check was unavailable or inconclusive
    And unavailable evidence does not appear as an eligibility error
