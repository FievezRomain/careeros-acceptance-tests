@BR-JOB-008
Feature: Owned discovery events can be replayed

  Scenario: A projector resumes committed opportunity versions within one account and tenant
    Given an account has active search criteria and discovers opportunities
    When a projector with the dedicated scope reads one page and resumes from its last position
    Then the feed returns only that account and tenant's discovery events in stable order
    And replay and unchanged rediscovery add no duplicate events
    And another account or tenant cannot read those events
