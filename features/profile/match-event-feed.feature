@BR-PRO-012
Feature: Read committed profile changes for matching
  Scenario: A projector resumes the owned match event feed
    Given committed profile facts and search criteria in the current account and tenant
    When an authorized projector reads the feed and resumes from a saved position
    Then it receives ordered committed events and can replay the same page
    And a new relevant profile change is visible after the saved position
    And the same account in a different tenant reads only that tenant's events
    And a regular profile read grant cannot read the internal event feed
